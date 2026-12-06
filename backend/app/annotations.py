"""The reader's marks: highlights, notes, bookmarks, and pictures pinned to a passage.

Every mark belongs to the reader who made it. A reader may mark any document they can read (their own, or one in a
collection lent to them), and nobody else ever sees those marks. A picture is either uploaded (PNG, JPEG, GIF or
WebP, checked by its bytes, never SVG) or drawn by the configured image model from a prompt the reader wrote.
"""
import base64
import json
import logging
from datetime import timedelta
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from .auth import current_email, current_owner
from .config import settings
from .database import Annotation, Document, Folder, Session, Share, now, uid
from .storage import storage

logger = logging.getLogger(__name__)
router = APIRouter()
Owner = Annotated[str, Depends(current_owner)]
Email = Annotated[str, Depends(current_email)]
Color = Literal["amber", "green", "rose", "blue", "violet"]
Kind = Literal["highlight", "note", "bookmark"]
Rect = tuple[float, float, float, float]
IMAGE_TYPES = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"}


class AnnotationInput(BaseModel):
    page_number: int = Field(ge=1, le=100000)
    kind: Kind = "highlight"
    color: Color = "amber"
    quote: str = Field(default="", max_length=5000)
    start_char: int | None = Field(default=None, ge=0)
    end_char: int | None = Field(default=None, ge=0)
    rects: list[Rect] = Field(default_factory=list, max_length=400)
    note: str = Field(default="", max_length=20000)


class AnnotationPatch(BaseModel):
    color: Color | None = None
    note: str | None = Field(default=None, max_length=20000)


class ImagePrompt(BaseModel):
    prompt: str = Field(min_length=3, max_length=1500, pattern=r"\S")


def readable(session, document_id, owner, email):
    """Your own document, or one inside a collection lent to your address (or a divider inside it)."""
    document = session.get(Document, document_id)
    if document and document.owner_id == owner:
        return document
    if document and document.folder_id and email:
        lent = set(session.scalars(select(Share.folder_id).where(Share.grantee_email == email)).all())
        folder = session.get(Folder, document.folder_id)
        if document.folder_id in lent or (folder and folder.parent_id in lent):
            return document
    raise HTTPException(404, "Document not found")


def own_annotation(session, annotation_id, owner):
    annotation = session.get(Annotation, annotation_id)
    if not annotation or annotation.owner_id != owner:
        raise HTTPException(404, "That mark does not exist")
    return annotation


def annotation_dict(annotation):
    return {
        "id": annotation.id, "document_id": annotation.document_id, "page_number": annotation.page_number,
        "kind": annotation.kind, "color": annotation.color, "quote": annotation.quote,
        "start_char": annotation.start_char, "end_char": annotation.end_char, "rects": annotation.rects or [],
        "note": annotation.note, "image": bool(annotation.image_key), "image_source": annotation.image_source,
        "image_prompt": annotation.image_prompt, "image_at": annotation.image_at,
        "created_at": annotation.created_at, "updated_at": annotation.updated_at,
    }


def clean_rects(rects):
    # Fractions of the rendered page; anything wildly off the page is a client bug, not a highlight.
    return [[round(x, 5), round(y, 5), round(w, 5), round(h, 5)] for x, y, w, h in rects
            if -0.05 <= x <= 1.05 and -0.05 <= y <= 1.05 and 0 < w <= 1.1 and 0 < h <= 1.1]


def image_type(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def drop_image(annotation):
    if annotation.image_key:
        try:
            storage.delete(annotation.image_key)
        except Exception:
            logger.exception("Could not remove picture %s", annotation.image_key)
    annotation.image_key = annotation.image_mime = annotation.image_source = None
    annotation.image_prompt = ""
    annotation.image_at = None


def attach_image(annotation, data, source, prompt=""):
    mime = image_type(data)
    if not mime:
        raise HTTPException(400, "Choose a PNG, JPEG, GIF or WebP picture")
    if len(data) > settings.max_image_mb * 1024 * 1024:
        raise HTTPException(413, f"Pictures must be smaller than {settings.max_image_mb} MB")
    key = f"annotations/{annotation.id}/{uid()}.{IMAGE_TYPES[mime]}"
    storage.put(key, data, mime)
    drop_image(annotation)
    annotation.image_key, annotation.image_mime, annotation.image_source = key, mime, source
    annotation.image_prompt, annotation.image_at = prompt, now()


def generation_available():
    if settings.image_provider == "openai":
        return bool(settings.image_api_key and settings.image_api_url)
    return settings.image_provider == "bedrock"


def generate_image(prompt):
    """One picture from the configured provider, as bytes. Raises RuntimeError with a reader-facing reason."""
    if settings.image_provider == "bedrock":
        import boto3
        model = settings.image_model or "amazon.nova-canvas-v1:0"
        if model.startswith("stability."):
            body = {"prompt": prompt, "aspect_ratio": "1:1", "output_format": "png"}
        else:
            body = {"taskType": "TEXT_IMAGE", "textToImageParams": {"text": prompt[:1024]},
                    "imageGenerationConfig": {"numberOfImages": 1, "width": 1024, "height": 1024, "quality": "standard"}}
        client = boto3.client("bedrock-runtime", region_name=settings.aws_region or None)
        result = json.loads(client.invoke_model(modelId=model, body=json.dumps(body))["body"].read())
        if result.get("error"):
            raise RuntimeError(str(result["error"])[:300])
        return base64.b64decode(result["images"][0])
    if settings.image_provider == "openai":
        response = httpx.post(
            settings.image_api_url.rstrip("/") + "/images/generations", timeout=120,
            headers={"Authorization": f"Bearer {settings.image_api_key}"},
            json={"model": settings.image_model or "gpt-image-1", "prompt": prompt, "n": 1, "size": "1024x1024"},
        )
        if response.status_code >= 400:
            try:
                reason = response.json().get("error", {}).get("message", "")
            except ValueError:
                reason = ""
            raise RuntimeError(reason[:300] or f"The image service answered {response.status_code}")
        item = response.json()["data"][0]
        if item.get("b64_json"):
            return base64.b64decode(item["b64_json"])
        if str(item.get("url", "")).startswith("https://"):
            return httpx.get(item["url"], timeout=60, follow_redirects=True).content
        raise RuntimeError("The image service returned no picture")
    raise RuntimeError("Picture drawing is not set up on this library")


@router.get("/api/documents/{document_id}/annotations")
def list_annotations(document_id: str, owner: Owner, email: Email):
    with Session() as session:
        readable(session, document_id, owner, email)
        rows = session.scalars(select(Annotation).where(Annotation.document_id == document_id, Annotation.owner_id == owner)
                               .order_by(Annotation.page_number, Annotation.created_at)).all()
        return {"annotations": [annotation_dict(row) for row in rows], "image_generation": generation_available()}


@router.post("/api/documents/{document_id}/annotations", status_code=201)
def create_annotation(document_id: str, payload: AnnotationInput, owner: Owner, email: Email):
    if payload.kind == "highlight" and not (payload.quote.strip() or payload.rects):
        raise HTTPException(400, "Select some words to highlight")
    if (payload.start_char is None) != (payload.end_char is None) or (payload.start_char is not None and payload.end_char <= payload.start_char):
        raise HTTPException(400, "A highlight needs a start before its end")
    with Session.begin() as session:
        document = readable(session, document_id, owner, email)
        if document.page_count and payload.page_number > max(document.page_count, 1):
            raise HTTPException(400, "That page is not in this document")
        if session.scalar(select(func.count()).select_from(Annotation).where(Annotation.owner_id == owner, Annotation.document_id == document_id)) >= 2000:
            raise HTTPException(400, "This document already holds 2,000 of your marks")
        annotation = Annotation(owner_id=owner, document_id=document_id, **{**payload.model_dump(), "rects": clean_rects(payload.rects)})
        session.add(annotation)
        session.flush()
        return annotation_dict(annotation)


@router.patch("/api/annotations/{annotation_id}")
def edit_annotation(annotation_id: str, payload: AnnotationPatch, owner: Owner):
    with Session.begin() as session:
        annotation = own_annotation(session, annotation_id, owner)
        if payload.color is not None:
            annotation.color = payload.color
        if payload.note is not None:
            annotation.note = payload.note
        return annotation_dict(annotation)


@router.delete("/api/annotations/{annotation_id}")
def delete_annotation(annotation_id: str, owner: Owner):
    with Session.begin() as session:
        annotation = own_annotation(session, annotation_id, owner)
        drop_image(annotation)
        session.delete(annotation)
    return {"deleted": True}


@router.post("/api/annotations/{annotation_id}/image")
async def upload_image(annotation_id: str, owner: Owner, file: UploadFile = File(...)):
    data = await file.read(settings.max_image_mb * 1024 * 1024 + 1)
    with Session.begin() as session:
        annotation = own_annotation(session, annotation_id, owner)
        attach_image(annotation, data, "upload")
        return annotation_dict(annotation)


@router.post("/api/annotations/{annotation_id}/image/generate")
def draw_image(annotation_id: str, payload: ImagePrompt, owner: Owner):
    if not generation_available():
        raise HTTPException(503, "Picture drawing is not set up on this library. You can still add your own picture.")
    with Session() as session:
        own_annotation(session, annotation_id, owner)
        recent = session.scalar(select(func.count()).select_from(Annotation).where(
            Annotation.owner_id == owner, Annotation.image_source == "ai", Annotation.image_at >= now() - timedelta(hours=1)))
        if recent >= settings.max_images_per_hour:
            raise HTTPException(429, f"The picture limit is {settings.max_images_per_hour} drawings per hour. Please try again later.")
    try:
        data = generate_image(payload.prompt.strip())
    except Exception as exc:
        logger.exception("Picture generation failed")
        reason = str(exc) if isinstance(exc, RuntimeError) else "The image model could not draw this. Try rewording the prompt."
        raise HTTPException(502, reason) from None
    with Session.begin() as session:
        annotation = own_annotation(session, annotation_id, owner)
        attach_image(annotation, data, "ai", payload.prompt.strip())
        return annotation_dict(annotation)


@router.delete("/api/annotations/{annotation_id}/image")
def remove_image(annotation_id: str, owner: Owner):
    with Session.begin() as session:
        annotation = own_annotation(session, annotation_id, owner)
        drop_image(annotation)
        return annotation_dict(annotation)


@router.get("/api/annotations/{annotation_id}/image")
def get_image(annotation_id: str, owner: Owner):
    with Session() as session:
        annotation = own_annotation(session, annotation_id, owner)
        if not annotation.image_key:
            raise HTTPException(404, "This mark has no picture")
        return Response(storage.get(annotation.image_key), media_type=annotation.image_mime, headers={"Content-Security-Policy": "sandbox"})
