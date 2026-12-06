import base64

import app.annotations as annotations
from app.auth import current_email, current_owner
from app.config import settings
from app.main import app
from test_library import upload

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


def test_a_reader_highlights_notes_and_bookmarks_a_document(client):
    doc = upload(client, b"Mosses hold water like sponges and shelter the seedlings of the forest floor.")["document"]
    base = f"/api/documents/{doc['id']}/annotations"
    listing = client.get(base).json()
    assert listing == {"annotations": [], "image_generation": False}

    mark = client.post(base, json={"page_number": 1, "quote": "hold water like sponges", "start_char": 7, "end_char": 30,
                                   "rects": [[0.1, 0.2, 0.3, 0.02], [5, 5, 1, 1]], "color": "green"}).json()
    assert mark["kind"] == "highlight" and mark["color"] == "green" and mark["rects"] == [[0.1, 0.2, 0.3, 0.02]]
    note = client.post(base, json={"page_number": 1, "kind": "note", "note": "Compare with lichens."}).json()
    client.post(base, json={"page_number": 1, "kind": "bookmark"})
    assert client.post(base, json={"page_number": 1, "quote": "  "}).status_code == 400
    assert client.post(base, json={"page_number": 1, "quote": "x", "start_char": 9, "end_char": 3}).status_code == 400
    assert client.post(base, json={"page_number": 1, "quote": "x", "color": "plaid"}).status_code == 422
    assert client.post(base, json={"page_number": 99, "quote": "beyond"}).status_code == 400

    edited = client.patch(f"/api/annotations/{mark['id']}", json={"note": "Why sponges?", "color": "rose"}).json()
    assert edited["note"] == "Why sponges?" and edited["color"] == "rose"
    assert [a["kind"] for a in client.get(base).json()["annotations"]] == ["highlight", "note", "bookmark"]
    assert client.delete(f"/api/annotations/{note['id']}").json()["deleted"]
    assert len(client.get(base).json()["annotations"]) == 2


def test_marks_are_private_even_in_a_lent_collection(client):
    folder = client.post("/api/folders", json={"name": "Lent"}).json()
    doc = upload(client, b"A shared field guide to the ferns of shaded ravines and their spores.", folder_id=folder["id"])["document"]
    client.post(f"/api/folders/{folder['id']}/shares", json={"email": "friend@example.org"})
    mine = client.post(f"/api/documents/{doc['id']}/annotations", json={"page_number": 1, "quote": "ferns"}).json()

    app.dependency_overrides[current_owner] = lambda: "friend-uid"
    app.dependency_overrides[current_email] = lambda: "friend@example.org"
    assert client.get(f"/api/documents/{doc['id']}/annotations").json()["annotations"] == []
    theirs = client.post(f"/api/documents/{doc['id']}/annotations", json={"page_number": 1, "quote": "spores"})
    assert theirs.status_code == 201
    assert client.patch(f"/api/annotations/{mine['id']}", json={"note": "mine now"}).status_code == 404
    assert client.delete(f"/api/annotations/{mine['id']}").status_code == 404
    assert client.get(f"/api/annotations/{mine['id']}/image").status_code == 404

    app.dependency_overrides[current_owner] = lambda: "stranger"
    app.dependency_overrides[current_email] = lambda: "stranger@example.org"
    assert client.get(f"/api/documents/{doc['id']}/annotations").status_code == 404
    assert client.post(f"/api/documents/{doc['id']}/annotations", json={"page_number": 1, "quote": "x"}).status_code == 404

    app.dependency_overrides.clear()
    assert [a["quote"] for a in client.get(f"/api/documents/{doc['id']}/annotations").json()["annotations"]] == ["ferns"]


def test_pictures_are_checked_stored_and_removed_with_their_mark(client):
    doc = upload(client, b"The heron waits motionless in the shallows before it strikes at a passing fish.")["document"]
    mark = client.post(f"/api/documents/{doc['id']}/annotations", json={"page_number": 1, "quote": "heron waits"}).json()
    url = f"/api/annotations/{mark['id']}/image"
    assert client.post(url, files={"file": ("x.svg", b"<svg onload='alert(1)'/>", "image/svg+xml")}).status_code == 400
    added = client.post(url, files={"file": ("heron.png", PNG, "image/png")}).json()
    assert added["image"] and added["image_source"] == "upload"
    picture = client.get(url)
    assert picture.content == PNG and picture.headers["content-type"] == "image/png" and picture.headers["content-security-policy"] == "sandbox"
    first_key = next(iter((settings.data_dir / "files" / "annotations" / mark["id"]).iterdir()))
    client.post(url, files={"file": ("heron.png", PNG, "image/png")})
    assert not first_key.exists()
    assert client.post(f"/api/annotations/{mark['id']}/image/generate", json={"prompt": "a heron"}).status_code == 503

    assert client.delete("/api/documents/" + doc["id"]).json()["deleted"]
    assert not any((settings.data_dir / "files" / "annotations" / mark["id"]).iterdir())


def test_a_drawn_picture_is_pinned_with_its_prompt_and_rate_limited(client, monkeypatch):
    monkeypatch.setattr(settings, "image_provider", "openai")
    monkeypatch.setattr(settings, "image_api_key", "test-key")
    monkeypatch.setattr(settings, "max_images_per_hour", 1)
    prompts = []
    monkeypatch.setattr(annotations, "generate_image", lambda prompt: prompts.append(prompt) or PNG)
    doc = upload(client, b"A lantern swings above the night market as the vendors fold their awnings.")["document"]
    base = f"/api/documents/{doc['id']}/annotations"
    assert client.get(base).json()["image_generation"] is True
    mark = client.post(base, json={"page_number": 1, "quote": "lantern swings"}).json()
    drawn = client.post(f"/api/annotations/{mark['id']}/image/generate", json={"prompt": " A lantern over a night market "}).json()
    assert drawn["image_source"] == "ai" and drawn["image_prompt"] == "A lantern over a night market" and prompts == ["A lantern over a night market"]
    other = client.post(base, json={"page_number": 1, "kind": "note"}).json()
    assert client.post(f"/api/annotations/{other['id']}/image/generate", json={"prompt": "again"}).status_code == 429

    monkeypatch.setattr(settings, "max_images_per_hour", 5)
    monkeypatch.setattr(annotations, "generate_image", lambda prompt: b"not a picture")
    assert client.post(f"/api/annotations/{other['id']}/image/generate", json={"prompt": "broken"}).status_code == 400
