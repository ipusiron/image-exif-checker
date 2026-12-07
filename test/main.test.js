const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ExifReader = require("../vendor/exifreader/exif-reader.min.js");
const ExifLogic = require("../exif-logic.js");
const source = fs.readFileSync(path.join(__dirname, "../main.js"), "utf8");
const jpeg = fs.readFileSync(path.join(__dirname, "test_sensitive.jpg"));

function element() {
  return {
    textContent: "", value: "", disabled: false, children: [], events: {}, dataset: {},
    classList: { add() {}, remove() {} },
    addEventListener(name, handler) { this.events[name] = handler; },
    setAttribute() {},
    appendChild(child) { this.children.push(child); },
    replaceChildren() { this.children = []; this.textContent = ""; },
    append(...children) { this.children.push(...children); }
  };
}

function harness(reader = ExifReader) {
  const nodes = {};
  const downloads = [];
  const document = {
    getElementById(id) { return nodes[id] ||= element(); },
    addEventListener() {},
    createElement: element,
    createTextNode(text) { return { textContent: text }; },
    querySelector() { return { value: "lossless" }; }
  };
  const context = vm.createContext({
    document, Blob, Uint8Array, ExifReader: reader, ExifLogic,
    I18n: { init() {}, t(key) { return key; }, formatNumber: String }
  });
  vm.runInContext(source, context);
  context.loadImage = async () => ({});
  context.downloadBlob = async (blob, name) => { downloads.push({ blob, name }); };
  const load = bytes => context.handleFile({
    name: "synthetic.jpg",
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  });
  return { nodes, downloads, load, context };
}

test("readable JPEG with invalid Exif reports unknown metadata and still permits cleaning", async () => {
  const malformed = Buffer.from(jpeg);
  malformed[12] = 255;
  assert.throws(() => ExifReader.load(malformed), /Illegal byte order/);
  const app = harness();
  await app.load(malformed);
  assert.equal(app.nodes.metaInfo.textContent, "error.metadataUnreadable");
  assert.equal(app.nodes.cleanButton.disabled, false);
  await app.nodes.cleanButton.events.click();
  assert.equal(app.downloads.length, 1);
  assert.equal(app.downloads[0].blob.size, 2509);
  assert.match(app.nodes.resultInfo.textContent, /verify\.clean/);
});

test("normal Exif and a stripped JPEG retain their successful analysis states", async () => {
  const app = harness();
  await app.load(jpeg);
  assert.equal(app.nodes.metaInfo.children[0].textContent, "risk.found");
  await app.load(ExifLogic.stripJpegMetadata(jpeg));
  assert.equal(app.nodes.metaInfo.children[0].textContent, "risk.none");
  assert.equal(app.nodes.cleanButton.disabled, false);
});

test("only ExifReader's MetadataMissingError means metadata is absent", async () => {
  const missing = new ExifReader.errors.MetadataMissingError();
  const absent = harness({ ...ExifReader, load() { throw missing; } });
  await absent.load(jpeg);
  assert.equal(absent.nodes.metaInfo.children[1].textContent, "meta.none");
  await absent.nodes.cleanButton.events.click();
  assert.match(absent.nodes.resultInfo.textContent, /verify\.noMetadata/);
  assert.equal(absent.downloads.length, 1);

  const sameMessage = harness({ ...ExifReader, load() { throw new Error(missing.message); } });
  await sameMessage.load(jpeg);
  assert.equal(sameMessage.nodes.metaInfo.textContent, "error.metadataUnreadable");
});

test("output analysis errors report an unverified result while preserving the download", async () => {
  let calls = 0;
  const app = harness({ ...ExifReader, load(buffer) {
    if (++calls === 1) return ExifReader.load(buffer);
    throw new RangeError("Invalid metadata offset");
  } });
  await app.load(jpeg);
  await app.nodes.cleanButton.events.click();
  assert.match(app.nodes.resultInfo.textContent, /verify\.unknown/);
  assert.doesNotMatch(app.nodes.resultInfo.textContent, /verify\.(clean|noMetadata)/);
  assert.equal(app.downloads.length, 1);
  assert.equal(app.nodes.cleanButton.disabled, false);
});
