import assert from "node:assert/strict";
import { generateStampStripPng } from "../src/lib/strip-generator.ts";
import { generateStampStripSvg } from "../src/lib/strip-svg.ts";

function verifyPngBuffer(buf, label, expectedWidth = 1125, expectedHeight = 369) {
  assert.ok(buf instanceof Buffer || buf instanceof Uint8Array, `${label}: must be Buffer`);
  assert.ok(buf.length > 1000, `${label}: size must be > 1000 bytes`);
  assert.equal(buf[0], 0x89, `${label}: PNG magic byte 0`);
  assert.equal(buf[1], 0x50, `${label}: PNG magic byte 1 (P)`);
  assert.equal(buf[2], 0x4e, `${label}: PNG magic byte 2 (N)`);
  assert.equal(buf[3], 0x47, `${label}: PNG magic byte 3 (G)`);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const w = view.getUint32(16, false);
  const h = view.getUint32(20, false);
  assert.equal(w, expectedWidth, `${label}: PNG width must be ${expectedWidth}`);
  assert.equal(h, expectedHeight, `${label}: PNG height must be ${expectedHeight}`);
}

const stripCases = [
  { target: 1, stamps: 0, style: "pizzatown", icon: "☕", final: null },
  { target: 1, stamps: 1, style: "pizzatown", icon: "☕", final: "crown" },
  { target: 5, stamps: 2, style: "pizzatown", icon: "🍔", final: null },
  { target: 7, stamps: 3, style: "linear_dark", icon: "☕", final: "sparkles" },
  { target: 10, stamps: 5, style: "nails_white", icon: "✂️", final: "gift" },
  { target: 13, stamps: 6, style: "pizzatown", icon: "🚗", final: null },
  { target: 17, stamps: 9, style: "linear_dark", icon: "🔥", final: "trophy" },
  { target: 19, stamps: 10, style: "nails_white", icon: "❤️", final: null },
  { target: 23, stamps: 12, style: "pizzatown", icon: "🏋️", final: "party" },
  { target: 30, stamps: 15, style: "linear_dark", icon: "⭐", final: null },
  { target: 30, stamps: 30, style: "pizzatown", icon: "⭐", final: "crown" },
];

for (const c of stripCases) {
  const png = generateStampStripPng({
    targetStamps: c.target,
    stamps: c.stamps,
    brandColor: "#18181B",
    accentColor: "#10B981",
    stampIcon: c.icon,
    finalStampIcon: c.final,
    stripStyle: c.style,
  });
  verifyPngBuffer(png, `${c.style} ${c.stamps}/${c.target}`);

  const svg = generateStampStripSvg({
    targetStamps: c.target,
    stamps: c.stamps,
    brandColor: "#18181B",
    accentColor: "#10B981",
    stampIcon: c.icon,
    finalStampIcon: c.final,
    stripStyle: c.style,
  });
  assert.ok(svg.includes('width="1125" height="369"'), `SVG size for ${c.target}`);
  const circleCount = (svg.match(/<circle /g) || []).length;
  assert.equal(circleCount, c.target, `SVG must render exactly ${c.target} circles`);
}

console.log(`Verified ${stripCases.length} strip PNG + SVG cases (1-30 stamps, 1125x369).`);

// Optional HTTP check when cloudflare:workers is resolvable (skipped gracefully in bare Node)
try {
  const mod = await import("../src/server.ts");
  const server = mod.default;
  const req = new Request(
    "https://pointpass.me/api/strip/bayroast.png?stamps=6&target=13&brand=%231A1412&accent=%23D97706&icon=%E2%98%95&style=nails_white&final=crown",
  );
  const res = await server.fetch(req, {}, {});
  assert.equal(res.status, 200, "Server route must return 200 OK");
  assert.equal(res.headers.get("Content-Type"), "image/png", "Content-Type must be image/png");
  const resBytes = new Uint8Array(await res.arrayBuffer());
  verifyPngBuffer(resBytes, "Server HTTP Endpoint 13 stamps");
  console.log("Verified /api/strip/ HTTP endpoint: 200 OK, 1125x369 PNG.");
} catch (err) {
  if (err && typeof err === "object" && "code" in err && err.code === "ERR_UNSUPPORTED_ESM_URL_SCHEME") {
    console.log("Skipped src/server.ts HTTP test in bare Node (cloudflare:workers runtime-only module).");
  } else {
    throw err;
  }
}
