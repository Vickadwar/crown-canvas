import test from "node:test";
import assert from "node:assert/strict";
import { resolveQrCodeValue } from "../qr-url";
import {
  generateEmployeeAvatarDataUri,
  generateEmployeeAvatarSvg,
  getEmployeeInitials,
} from "../avatar-generator";
import {
  assembleAtomicPlaybackQueue,
  buildDailyBroadcastTimeline,
  chunkRecognitionsIntoWallPages,
  computeSyncedPlaybackCursor,
  getStableSlideContentKey,
  interleavePlaybackItems,
  matchesPromotionForScreen,
  matchesScreenTarget,
  pairNewsletterPagesIntoSpreads,
  resolveActiveRotationStep,
  resolveEffectivePromoCadence,
  resolvePreservedSlideIndex,
  type ScheduleRecord,
} from "../schedule-resolver";

test("resolveQrCodeValue shows destination domain directly in direct mode and custom branded domain in tracked mode", () => {
  const direct = resolveQrCodeValue({
    destinationUrl: "https://www.crownpaints.co.ke/product-category/decorative",
    mode: "direct",
    kind: "sidebar",
    screenId: "11111111-1111-4111-8111-111111111111",
    currentOrigin: "https://digital-screen-three.vercel.app",
  });
  assert.equal(direct, "https://www.crownpaints.co.ke/product-category/decorative");

  const trackedCustom = resolveQrCodeValue({
    destinationUrl: "https://www.crownpaints.co.ke/product-category/decorative",
    mode: "tracked",
    kind: "sidebar",
    screenId: "11111111-1111-4111-8111-111111111111",
    sidebarProfileId: "22222222-2222-4222-8222-222222222222",
    currentOrigin: "http://localhost:3000",
    configuredAppUrl: "https://go.crownpaints.co.ke",
  });
  assert.equal(
    trackedCustom,
    "https://go.crownpaints.co.ke/q/sb?s=11111111-1111-4111-8111-111111111111&sp=22222222-2222-4222-8222-222222222222"
  );
});

test("generateEmployeeAvatarSvg produces crisp deterministic vector avatars across all 3 styles", () => {
  assert.equal(getEmployeeInitials("Grace Wanjiku"), "GW");
  assert.equal(getEmployeeInitials("Amina"), "AM");

  const illustrated = generateEmployeeAvatarSvg({
    name: "Grace Wanjiku",
    style: "illustrated",
  });
  assert.match(illustrated, /^<svg /);
  assert.match(illustrated, /<\/svg>$/);

  const crownBadge = generateEmployeeAvatarSvg({
    name: "David Ochieng",
    style: "crown_badge",
  });
  assert.match(crownBadge, />DO</);

  const uri = generateEmployeeAvatarDataUri({
    name: "Amina Hassan",
    style: "geometric",
  });
  assert.ok(uri.startsWith("data:image/svg+xml;charset=utf-8,"));
});

test("matchesScreenTarget enforces date windows and multi-screen targeting", () => {
  const ctx = {
    screenId: "scr-2",
    branchId: "br-1",
    countryId: "ke",
    groupId: "grp-1",
    screenRole: "showroom_customer",
    timezone: "Africa/Nairobi",
  };
  const now = new Date("2026-11-26T09:00:00Z");

  assert.equal(
    matchesScreenTarget(
      {
        targetType: "screen",
        targetId: "scr-1",
        targetScreenIds: ["scr-1", "scr-2"],
        startDate: "2026-11-01T00:00:00Z",
        endDate: "2026-12-01T00:00:00Z",
        isActive: true,
      },
      ctx,
      now
    ),
    true
  );

  // Expired campaign must not match
  assert.equal(
    matchesScreenTarget(
      {
        targetType: "global",
        targetId: null,
        endDate: "2026-11-20T00:00:00Z",
        isActive: true,
      },
      ctx,
      now
    ),
    false
  );
});

test("resolveActiveRotationStep cycles seamlessly across chained Playlist -> Promotions -> Recognitions steps", () => {
  const sequence = [
    { kind: "playlist" as const, playlistId: "pl-a", label: "Main", durationMinutes: 15 },
    { kind: "promotions" as const, playlistId: null, label: "Promos", durationMinutes: 5 },
    { kind: "recognitions" as const, playlistId: null, label: "Stars", durationMinutes: 10 },
  ];

  // Total cycle = 30 min. At 09:10 EAT (06:10Z) -> minuteOfDay % 30 = 10 -> Step 0 (Main)
  const stepA = resolveActiveRotationStep(
    sequence,
    new Date("2026-11-26T06:10:00Z"),
    "Africa/Nairobi"
  );
  assert.equal(stepA?.step.kind, "playlist");
  assert.equal(stepA?.stepIndex, 0);

  // At 09:17 EAT (06:17Z) -> minuteOfDay % 30 = 17 -> Step 1 (Promotions)
  const stepB = resolveActiveRotationStep(
    sequence,
    new Date("2026-11-26T06:17:00Z"),
    "Africa/Nairobi"
  );
  assert.equal(stepB?.step.kind, "promotions");
  assert.equal(stepB?.stepIndex, 1);

  // At 09:24 EAT (06:24Z) -> minuteOfDay % 30 = 24 -> Step 2 (Recognitions)
  const stepC = resolveActiveRotationStep(
    sequence,
    new Date("2026-11-26T06:24:00Z"),
    "Africa/Nairobi"
  );
  assert.equal(stepC?.step.kind, "recognitions");
  assert.equal(stepC?.stepIndex, 2);
});

test("interleavePlaybackItems injects targeted Promotions every N slides and Employee Spotlights cleanly", () => {
  const interleaved = interleavePlaybackItems({
    baseItems: ["S1", "S2", "S3", "S4", "S5", "S6"],
    promotions: ["P1", "P2"],
    promoEveryN: 3,
    recognitions: ["E1"],
    recognitionEveryN: 6,
  });

  assert.deepEqual(interleaved, ["S1", "S2", "S3", "P1", "S4", "S5", "S6", "P2", "E1"]);
});

test("buildDailyBroadcastTimeline builds 24 hourly broadcast slots for a screen", () => {
  const schedules: ScheduleRecord[] = [
    {
      id: "sch-1",
      name: "Weekday Showroom",
      playlistId: "pl-1",
      targetType: "global",
      targetId: null,
      targetScreenRole: null,
      priority: 20,
      startDate: null,
      endDate: null,
      daysOfWeek: [1, 2, 3, 4, 5],
      daypartStart: "08:00",
      daypartEnd: "18:00",
      rotationSequence: [
        { kind: "playlist", playlistId: "pl-1", durationMinutes: 15 },
        { kind: "promotions", playlistId: null, durationMinutes: 5 },
      ],
      isActive: true,
    },
  ];

  const slots = buildDailyBroadcastTimeline(
    schedules,
    {
      screenId: "s1",
      branchId: "b1",
      screenRole: "showroom_customer",
      timezone: "Africa/Nairobi",
    },
    1 // Monday
  );
  assert.equal(slots.length, 24);
  assert.equal(slots[7].scheduleName, null);
  assert.equal(slots[10].scheduleName, "Weekday Showroom");
  assert.equal(slots[10].hasRotation, true);
  assert.equal(slots[19].scheduleName, null);
});

test("chunkRecognitionsIntoWallPages paginates 25 employees into 3 sequential 10-per-slide pages", () => {
  const employees = Array.from({ length: 25 }, (_, i) => ({
    id: `emp-${i + 1}`,
    name: `Employee ${i + 1}`,
  }));

  const pages = chunkRecognitionsIntoWallPages(employees, 10);
  assert.equal(pages.length, 3);
  assert.equal(pages[0].page, 1);
  assert.equal(pages[0].totalPages, 3);
  assert.equal(pages[0].employees.length, 10);
  assert.equal(pages[1].page, 2);
  assert.equal(pages[1].employees.length, 10);
  assert.equal(pages[2].page, 3);
  assert.equal(pages[2].employees.length, 5);
  assert.equal(pages[0].employees[0].id, "emp-1");
  assert.equal(pages[1].employees[0].id, "emp-11");
  assert.equal(pages[2].employees[4].id, "emp-25");

  assert.deepEqual(chunkRecognitionsIntoWallPages([], 10), []);
});

test("resolvePreservedSlideIndex keeps currently playing video uninterrupted when promotions shift the queue", () => {
  const refreshedQueue = [
    { id: "vid-1" },
    { id: "promo-new-1" },
    { id: "vid-2" },
    { id: "rec-wall-page-1" },
    { id: "rec-wall-page-2" },
  ];

  // Currently playing vid-2 (was index 1, shifted to index 2 after promo injection)
  assert.equal(resolvePreservedSlideIndex(refreshedQueue, "vid-2", 1), 2);

  // If the current slide was removed, safely clamp fallback index inside the queue
  assert.equal(resolvePreservedSlideIndex(refreshedQueue, "removed-slide", 9), 4);
  assert.equal(resolvePreservedSlideIndex(refreshedQueue, null, 2), 2);

  // Empty queue always returns 0
  assert.equal(resolvePreservedSlideIndex([], "vid-2", 2), 0);

  // Publishing edits to an existing playlist regenerates playlist_items.id UUIDs;
  // stable content key matching must still keep the actively playing video uninterrupted!
  const republishedQueue = [
    { id: "new-row-uuid-1", kind: "media_asset", assetId: "asset-promo", sha256Checksum: "sha-p1" },
    { id: "new-row-uuid-2", kind: "media_asset", assetId: "asset-video-a", sha256Checksum: "sha-va" },
    { id: "new-row-uuid-3", kind: "media_asset", assetId: "asset-video-b", sha256Checksum: "sha-vb" },
  ];
  const playingKey = getStableSlideContentKey({
    id: "old-row-uuid-99",
    kind: "media_asset",
    assetId: "asset-video-b",
    sha256Checksum: "sha-vb",
  });
  assert.equal(
    resolvePreservedSlideIndex(republishedQueue, "old-row-uuid-99", 0, playingKey),
    2
  );
});

test("matchesPromotionForScreen honors explicit targetPlaylistIds on any TV playing that playlist while enforcing expiry", () => {
  const homeTvCtx = {
    screenId: "home-tv-2",
    branchId: "br-home",
    countryId: "ke",
    groupId: null,
    screenRole: "showroom_customer",
    timezone: "Africa/Nairobi",
  };
  const now = new Date("2026-11-26T12:00:00Z");

  // Promo originally targeted screen-1 ONLY, but was later embedded into playlist-B:
  // Home TV playing playlist-B MUST display it!
  assert.equal(
    matchesPromotionForScreen(
      {
        targetType: "screen",
        targetId: "screen-1",
        targetScreenIds: ["screen-1"],
        targetPlaylistIds: ["playlist-B"],
        startDate: "2026-11-01T00:00:00Z",
        endDate: "2026-12-01T00:00:00Z",
        isActive: true,
      },
      homeTvCtx,
      { activePlaylistId: "playlist-B", now }
    ),
    true
  );

  // Home TV playing playlist-A (not embedded) must NOT display it
  assert.equal(
    matchesPromotionForScreen(
      {
        targetType: "screen",
        targetId: "screen-1",
        targetScreenIds: ["screen-1"],
        targetPlaylistIds: ["playlist-B"],
        isActive: true,
      },
      homeTvCtx,
      { activePlaylistId: "playlist-A", now }
    ),
    false
  );

  // Expired embedded promo must still stop airing
  assert.equal(
    matchesPromotionForScreen(
      {
        targetType: "global",
        targetId: null,
        targetPlaylistIds: ["playlist-B"],
        endDate: "2026-11-20T00:00:00Z",
        isActive: true,
      },
      homeTvCtx,
      { activePlaylistId: "playlist-B", now }
    ),
    false
  );
});

test("resolveEffectivePromoCadence auto-interleaves every 3 slides by default (0) and respects explicit block (-1)", () => {
  assert.equal(resolveEffectivePromoCadence(0, true), 3);
  assert.equal(resolveEffectivePromoCadence(null, true), 3);
  assert.equal(resolveEffectivePromoCadence(5, true), 5);
  assert.equal(resolveEffectivePromoCadence(-1, true), 0);
  assert.equal(resolveEffectivePromoCadence(0, false), 0);
});

test("assembleAtomicPlaybackQueue keeps 3-page newsletters and multi-page recognition walls strictly contiguous", () => {
  const queue = assembleAtomicPlaybackQueue({
    baseItems: ["B1", "B2", "B3", "B4", "B5", "B6"],
    promotions: ["PROMO-1", "PROMO-2"],
    promoEveryN: 3,
    newsletterBlocks: [
      { items: ["NL-P1", "NL-P2", "NL-P3"], everyN: 4 },
    ],
    recognitionBlocks: [
      { items: ["REC-W1", "REC-W2"], everyN: 6 },
    ],
  });

  // Verify the 3-page newsletter stays strictly contiguous (never split by REC-W1 or PROMO-2!)
  const p1Idx = queue.indexOf("NL-P1");
  assert.ok(p1Idx >= 0);
  assert.equal(queue[p1Idx + 1], "NL-P2");
  assert.equal(queue[p1Idx + 2], "NL-P3");

  // Verify Recognition Wall pages stay strictly contiguous
  const r1Idx = queue.indexOf("REC-W1");
  assert.ok(r1Idx >= 0);
  assert.equal(queue[r1Idx + 1], "REC-W2");

  // Even when newsletter and recognition land on the same base-slide boundary (short playlist),
  // neither block ever splits the other!
  const shortQueue = assembleAtomicPlaybackQueue({
    baseItems: ["B1", "B2", "B3"],
    promotions: ["PROMO-1"],
    promoEveryN: 3,
    newsletterBlocks: [
      { items: ["NL-A1", "NL-A2", "NL-A3"], everyN: 4 },
      { items: ["NL-B1", "NL-B2"], everyN: 4 },
    ],
    recognitionBlocks: [{ items: ["REC-1", "REC-2"], everyN: 4 }],
  });

  assert.deepEqual(shortQueue, [
    "B1",
    "B2",
    "B3",
    "PROMO-1",
    "NL-A1",
    "NL-A2",
    "NL-A3",
    "NL-B1",
    "NL-B2",
    "REC-1",
    "REC-2",
  ]);
});

test("pairNewsletterPagesIntoSpreads pairs consecutive portrait pages into wide 2-page magazine spreads", () => {
  const threePages = [
    { pageNumber: 3, publicUrl: "https://cdn/p3.webp", durationSeconds: 15 },
    { pageNumber: 1, publicUrl: "https://cdn/p1.webp", durationSeconds: 15 },
    { pageNumber: 2, publicUrl: "https://cdn/p2.webp", durationSeconds: 15 },
  ];

  const spreads3 = pairNewsletterPagesIntoSpreads(threePages);
  assert.equal(spreads3.length, 2);
  assert.deepEqual(spreads3[0].pageNumbers, [1, 2]);
  assert.equal(spreads3[0].left.pageNumber, 1);
  assert.equal(spreads3[0].right?.pageNumber, 2);
  assert.equal(spreads3[0].durationSeconds, 20);
  assert.deepEqual(spreads3[1].pageNumbers, [3]);
  assert.equal(spreads3[1].left.pageNumber, 3);
  assert.equal(spreads3[1].right, null);
  assert.equal(spreads3[1].durationSeconds, 15);

  const fourPages = [
    ...threePages,
    { pageNumber: 4, publicUrl: "https://cdn/p4.webp", durationSeconds: 18 },
  ];
  const spreads4 = pairNewsletterPagesIntoSpreads(fourPages);
  assert.equal(spreads4.length, 2);
  assert.deepEqual(spreads4[0].pageNumbers, [1, 2]);
  assert.deepEqual(spreads4[1].pageNumbers, [3, 4]);
  assert.equal(spreads4[1].durationSeconds, 23);
});

test("computeSyncedPlaybackCursor locks multiple TVs onto identical slide & second from UTC time", () => {
  const items = [
    { id: "vid-1", durationSeconds: 30 },
    { id: "img-2", durationSeconds: 15 },
    { id: "vid-3", durationSeconds: 45 },
  ]; // totalCycleSeconds = 90s

  // At epoch second 100 -> 100 % 90 = 10s -> Slide 0, offset 10s, remaining 20s
  const t1 = computeSyncedPlaybackCursor(items, 100_000);
  assert.equal(t1.totalCycleSeconds, 90);
  assert.equal(t1.slideIndex, 0);
  assert.equal(t1.offsetSeconds, 10);
  assert.equal(t1.remainingSeconds, 20);

  // At epoch second 135 -> 135 % 90 = 45s -> Slide 2, offset 0s, remaining 45s
  const t2 = computeSyncedPlaybackCursor(items, 135_000);
  assert.equal(t2.slideIndex, 2);
  assert.equal(t2.offsetSeconds, 0);
  assert.equal(t2.remainingSeconds, 45);

  // Two TVs evaluating the same UTC timestamp produce byte-identical cursors
  const tvA = computeSyncedPlaybackCursor(items, 1_796_891_234_000);
  const tvB = computeSyncedPlaybackCursor(items, 1_796_891_234_000);
  assert.deepEqual(tvA, tvB);
});
