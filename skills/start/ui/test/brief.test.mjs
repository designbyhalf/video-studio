// The Brief page's brand part: no saved brands, saved brands with none picked, one picked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { installDom } from "./fake-dom.mjs";

installDom();
const { buildBrief } = await import("../page-brief.js");

const BRANDS = [{ slug: "acme", name: "Acme", status: "approved" }, { slug: "beta", name: "Beta", status: "draft" }];

function open(data, opts = {}) {
  let sent = null;
  const b = buildBrief(data, { onSend: async (x) => { sent = x; }, ...opts });
  const all = (sel) => b.el.querySelectorAll(sel);
  const input = (label) => all("input,textarea").find((n) => n.getAttribute("aria-label") === label);
  const chip = (text) => all(".chip").find((n) => n.textContent === text);
  const source = input("Where Claude can find the brand");
  const type = async (el, v) => { el.value = v; await el.dispatch("input"); };
  const send = async () => { if (!input("The video").value) await type(input("The video"), "A launch video"); await all(".btn").find((n) => n.textContent === "Start").click(); return sent; };
  const labels = () => all(".field-label").map((n) => n.textContent);
  return { ...b, chip, source, type, send, labels, text: () => b.el.textContent };
}

test("no saved brands: no chooser and no 'New brand', only the source input", async () => {
  const p = open({ brands: [] });
  assert.ok(!p.labels().includes("Brand"));
  assert.doesNotMatch(p.text(), /new brand/i);
  assert.ok(p.source.isShown);
  await p.type(p.source, " https://acme.com ");
  const sent = await p.send();
  assert.deepEqual([sent.brand, sent.brand_source], ["", "https://acme.com"]);
});

test("saved brands, none picked: the brands and the source input, no 'New brand'", async () => {
  const p = open({ brands: BRANDS });
  assert.ok(p.labels().includes("Brand"));
  assert.ok(p.chip("Acme") && p.chip("Beta (draft)"));
  assert.doesNotMatch(p.text(), /new brand/i);
  assert.equal(p.chip("Acme").getAttribute("aria-pressed"), "false");
  assert.ok(p.source.isShown);
  await p.type(p.source, "brand.pdf");
  const sent = await p.send();
  assert.deepEqual([sent.brand, sent.brand_source], ["", "brand.pdf"]);
});

test("a picked brand hides the input and sends no source; a second click brings it back", async () => {
  const p = open({ brands: BRANDS });
  await p.type(p.source, "https://other.com");
  await p.chip("Acme").click();
  assert.ok(!p.source.isShown);
  let sent = await p.send();
  assert.deepEqual([sent.brand, sent.brand_source], ["acme", ""]);
  await p.chip("Acme").click();
  assert.ok(p.source.isShown);
  sent = await p.send();
  assert.deepEqual([sent.brand, sent.brand_source], ["", "https://other.com"]);
});

test("prefill: a saved brand is picked; a url with no saved brand fills the input", () => {
  const named = open({ brands: BRANDS, prefill: { brand: "Acme" } });
  assert.equal(named.chip("Acme").getAttribute("aria-pressed"), "true");
  assert.ok(!named.source.isShown);
  for (const brands of [BRANDS, []]) {
    const p = open({ brands, prefill: { url: "https://x.com" } });
    assert.equal(p.source.value, "https://x.com");
    assert.ok(p.source.isShown);
  }
});

test("a sent brief (the saved list is gone) still shows its picked brand and no empty input", () => {
  const p = open({ brands: [] }, { readOnly: true, answer: { brief: { what: "x", brand: "acme", brand_source: "" } } });
  assert.equal(p.chip("acme").getAttribute("aria-pressed"), "true");
  assert.ok(!p.source.isShown);
});
