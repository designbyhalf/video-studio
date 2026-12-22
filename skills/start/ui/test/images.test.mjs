// Attached images: the upload is checked by the server, comments and storyboard requests keep only real uploads,
// and what Claude is handed names each file by its full path.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { serve, cleanImages } from "../serve.mjs";
import { installDom } from "./fake-dom.mjs";
import { pickImages, imageRequest, shotImages, shotComposer, IMAGE_MAX } from "../attach.js";

const STUDIO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "studio.mjs");
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "studio-img-")));
const P = path.join(root, "Projects", "demo");
let srv, base;

before(async () => {
  fs.mkdirSync(P, { recursive: true });
  const log = console.log; console.log = () => {};
  srv = await serve({ root, project: "Projects/demo", port: 4600 + Math.floor(Math.random() * 90), noOpen: true, exitOnStop: false });
  console.log = log;
  base = `http://127.0.0.1:${srv.port}`;
});
after(async () => { await srv.close(); fs.rmSync(root, { recursive: true, force: true }); });

const upload = (name, body, kind = "image") => fetch(`${base}/api/upload?${kind ? `kind=${kind}&` : ""}name=${encodeURIComponent(name)}`, { method: "POST", body });
const answer = (page, body) => fetch(`${base}/api/answer/${page}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const read = (rel) => JSON.parse(fs.readFileSync(path.join(P, rel), "utf8"));
const wait = (page) => new Promise((res, rej) => execFile(process.execPath, [STUDIO, "wait", page, "--root", root, "--project", "Projects/demo", "--timeout", "0.2"], (e, out) => (e ? rej(e) : res(out))));

test("upload: traversal stays inside public/uploads, names are unique, dot names and spaces are cleaned", async () => {
  assert.equal((await (await upload("../../../evil.png", PNG)).json()).file, "public/uploads/evil.png");
  assert.ok(!fs.existsSync(path.join(root, "evil.png")));
  const two = await Promise.all([upload("image.png", PNG), upload("image.png", PNG)].map(async (r) => (await (await r).json()).file));
  assert.deepEqual(two.sort(), ["public/uploads/image-2.png", "public/uploads/image.png"]);
  assert.equal((await (await upload("..png", PNG)).json()).file, "public/uploads/image-3.png");
  assert.equal((await (await upload("my shot.png", PNG)).json()).file, "public/uploads/my-shot.png");
  // A link already sitting at the name is never written through.
  fs.symlinkSync(path.join(root, "outside.png"), path.join(P, "public", "uploads", "link.png"));
  assert.equal((await (await upload("link.png", PNG)).json()).file, "public/uploads/link-2.png");
  assert.ok(!fs.existsSync(path.join(root, "outside.png")));
});

test("upload: type, content and size are checked on the server", async () => {
  assert.equal((await upload("notes.pdf", PNG)).status, 400);
  assert.equal((await upload("run.sh", PNG, "")).status, 400);
  assert.equal((await upload("fake.png", Buffer.from("<script>alert(1)</script>"))).status, 400);
  assert.equal((await upload("fake.svg", Buffer.from("hello"))).status, 400);
  assert.equal((await upload("big.png", Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX)]))).status, 413);
  assert.ok(!fs.existsSync(path.join(P, "public", "uploads", "big.png")));
  assert.equal((await upload("ok.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status, 200);
  const served = await fetch(`${base}/asset?p=public/uploads/ok.svg`);
  assert.equal(served.headers.get("content-security-policy"), "sandbox");
  // The brand page's other files still go through as before.
  assert.equal((await upload("guide.pdf", Buffer.from("%PDF-1.4"), "")).status, 200);
});

test("the page's own picker: images only, 15 MB, four at most", () => {
  const f = (name, size = 10, type = "") => ({ name, size, type });
  assert.equal(pickImages([f("a.pdf")]).ok.length, 0);
  assert.equal(pickImages([f("a.png", IMAGE_MAX + 1)]).ok.length, 0);
  assert.equal(pickImages([f("a.png"), f("b.JPG"), f("", 5, "image/png")], 2).ok.length, 2);
});

test("a comment with images round-trips into feedback.json and the lines Claude reads", async () => {
  const forged = [{ file: "uploads/image.png", name: "Screen shot.png" }, { file: "uploads/../../secret.png" }, { file: "/etc/passwd" }, { file: "uploads/missing.png" }, { file: "uploads/link.png" }, { file: "uploads/guide.pdf" }];
  const comments = [{ id: 1, n: 1, t: 2, text: "Use this here", images: forged }, { id: 2, n: 2, t: null, text: "No picture" }];
  const waiting = wait("feedback");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await answer("feedback", { action: "notes", video: "Projects/demo/out/preview-v1.mp4", comments })).status, 200);
  const saved = read("answers/feedback.json").comments;
  assert.deepEqual(saved[0].images, [{ file: "uploads/image.png", name: "Screen shot.png" }]);
  assert.ok(!("images" in saved[1]));
  const line = `  image: ${path.join(P, "public", "uploads", "image.png")} (attached by the user: do with it what their words say, place it in the shot or take it as a reference)`;
  const out = await waiting;
  assert.ok(out.includes(`Use this here\n${line}\n`), out);
  assert.doesNotMatch(out, /passwd|secret|missing/);
  const md = fs.readdirSync(path.join(P, "feedback")).find((f) => f.endsWith(".md"));
  assert.ok(fs.readFileSync(path.join(P, "feedback", md), "utf8").includes(line));
  assert.equal(cleanImages(P, Array(9).fill({ file: "uploads/image.png" })).length, 4);
});

test("storyboard row: one request carries several images; default words when none are typed; both reach Claude", async () => {
  const images = [{ file: "uploads/image.png", name: "a.png" }, { file: "uploads/image-2.png", name: "b.png" }];
  const a = imageRequest(2, images);
  assert.deepEqual(a.body, { decision: "note", general: "Shot 2: the user attached images for this shot", id: a.id, ts: a.ts, shot: 2, images });
  const b = imageRequest(3, [images[1]], "  Take the colours from this  ");
  assert.equal(b.text, "Take the colours from this");
  await answer("script", a.body);
  await answer("script", b.body);
  const list = read("answers/script-requests.json");
  assert.deepEqual(list.map((r) => [r.text, r.shot, r.images.length]), [[a.text, 2, 2], [b.text, 3, 1]]);
  const out = await wait("script");
  const line = (file) => `  image: ${path.join(P, "public", "uploads", file)} (attached by the user: do with it what their words say, place it in the shot or take it as a reference)`;
  assert.ok(out.includes(`about shot 2\n\nNote: ${a.text}\n${line("image.png")}\n${line("image-2.png")}`), out);
  assert.ok(out.includes(`about shot 3\n\nNote: ${b.text}\n${line("image-2.png")}`), out);
  const snap = await (await fetch(`${base}/api/project`)).json();
  assert.equal(snap.scriptRequests.length, 2);
  assert.deepEqual(shotImages("2", snap.scriptRequests, [{ id: a.id, status: "working", text: a.text }]).map((x) => [x.images.length, x.status]), [[2, "working"]]);
  assert.deepEqual(shotImages(4, snap.scriptRequests), []);
});

test("row composer: nothing goes out until Send; removing every image sends nothing; one request for all", async () => {
  installDom();
  const real = globalThis.fetch;
  const uploaded = [], sent = [];
  globalThis.fetch = async (url) => { uploaded.push(url); return { ok: true, json: async () => ({ file: `public/uploads/${uploaded.length}.png` }) }; };
  try {
    const draft = { items: [], text: "" };
    const { el, add } = shotComposer(2, draft, async (q) => sent.push(q.body));
    const send = () => el.querySelectorAll(".btn").find((n) => n.textContent === "Send");
    const file = (name) => new File(["x"], name, { type: "image/png" });
    assert.ok(send().disabled);
    add([file("a.png"), file("b.png")]);
    assert.ok(!send().disabled);
    while (draft.items.length) await el.querySelector(".img-x").click();
    assert.ok(send().disabled);
    await send().click();
    assert.deepEqual([sent.length, uploaded.length], [0, 0]);
    add(["a", "b", "c", "d"].map((n) => file(`${n}.png`)));
    assert.equal(draft.items.length, 4);
    await send().click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].images.map((i) => i.name), ["a.png", "b.png", "c.png", "d.png"]);
    assert.deepEqual([draft.items.length, draft.text], [0, ""]);
  } finally { globalThis.fetch = real; }
});
