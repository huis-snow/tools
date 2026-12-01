"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const core = require("../online-room-core.js");

const ROOT = path.resolve(__dirname, "../..");

function validResponse(index = 0) {
  return {
    nickname: `참여자 ${index + 1}`,
    slots: index % 2 ? "_".repeat(28) : "A".repeat(28),
    updatedAt: { seconds: index },
  };
}

function validRoom(overrides = {}) {
  return {
    version: 1,
    title: "절렉 공대 가능한 시간",
    timezone: "Asia/Seoul",
    startHour: 8,
    startDay: 0,
    ownerUid: "owner-uid",
    locked: false,
    responses: {},
    createdAt: { seconds: 1 },
    updatedAt: { seconds: 1 },
    ...overrides,
  };
}

test("방 ID는 암호학적 난수 16바이트를 22자 base64url로 만든다", () => {
  const fakeCrypto = {
    getRandomValues(bytes) {
      bytes.forEach((_value, index) => {
        bytes[index] = index;
      });
      return bytes;
    },
  };
  const roomId = core.createRoomId(fakeCrypto);
  assert.equal(roomId, "AAECAwQFBgcICQoLDA0ODw");
  assert.equal(roomId.length, 22);
  assert.equal(core.validateRoomId(roomId), roomId);
  assert.throws(() => core.validateRoomId("short"));
  assert.throws(() => core.createRoomId({}));
});

test("방 설정은 필수 텍스트와 시간 범위를 정규화한다", () => {
  assert.deepEqual(core.normalizeRoomDraft({
    title: "  새벽 공대  ",
    timezone: "Asia/Seoul",
    startHour: "8",
    startDate: "2026-07-22",
  }), {
    version: 1,
    title: "새벽 공대",
    timezone: "Asia/Seoul",
    startHour: 8,
    startDay: 2,
    startDate: "2026-07-22",
  });
  assert.throws(() => core.normalizeRoomDraft({
    title: "",
    timezone: "Asia/Seoul",
    startHour: 8,
    startDate: "2026-07-20",
  }));
  assert.throws(() => core.normalizeRoomDraft({
    title: "방",
    timezone: "Asia Seoul",
    startHour: 8,
    startDate: "2026-07-20",
  }));
  assert.throws(() => core.normalizeRoomDraft({
    title: "방",
    timezone: "Asia/Seoul",
    startHour: 24,
    startDate: "2026-07-20",
  }));
  assert.throws(() => core.normalizeRoomDraft({
    title: "방",
    timezone: "Asia/Seoul",
    startHour: 8,
  }));
});

test("기간 시작일은 윤년·월말을 검증하고 월요일 기준 요일과 날짜 이동을 계산한다", () => {
  assert.equal(core.normalizeCalendarDate("2024-02-29"), "2024-02-29");
  assert.throws(() => core.normalizeCalendarDate("2026-02-29"));
  assert.throws(() => core.normalizeCalendarDate("2026-04-31"));
  assert.throws(() => core.normalizeCalendarDate("2026-7-20"));
  assert.throws(() => core.normalizeCalendarDate("0000-01-01"));
  assert.equal(core.addCalendarDays("2024-02-28", 2), "2024-03-01");
  assert.equal(core.addCalendarDays("2026-12-29", 6), "2027-01-04");
  assert.equal(core.addCalendarDays("2026-01-01", -1), "2025-12-31");
  assert.equal(core.calendarWeekday("2026-07-20"), 0);
  assert.equal(core.calendarWeekday("2026-07-26"), 6);
  assert.equal(core.calendarWeekStart("2026-07-22"), "2026-07-20");
  assert.equal(core.roomSlotDate("2026-07-20", 0, 0, 0, 8), "2026-07-21");
});

test("참여자 응답은 닉네임과 정확한 28자 선택 데이터만 받는다", () => {
  assert.deepEqual(core.normalizeResponse({
    nickname: "  휴이스  ",
    slots: "_".repeat(28),
  }), {
    nickname: "휴이스",
    slots: "_".repeat(28),
  });
  assert.throws(() => core.normalizeResponse({ nickname: "", slots: "A".repeat(28) }));
  assert.throws(() => core.normalizeResponse({ nickname: "휴이스", slots: "A".repeat(27) }));
  assert.throws(() => core.normalizeResponse({ nickname: "휴이스", slots: "+".repeat(28) }));
});

test("8명을 넘는 방도 날짜를 포함해 모든 UID를 기존 취합 일정으로 변환한다", () => {
  const responses = Object.fromEntries(Array.from({ length: 24 }, (_value, index) => [
    `uid-${index}`,
    validResponse(index),
  ]));
  const room = core.normalizeRoomSnapshot(validRoom({
    startDate: "2026-07-20",
    responses,
  }), "AAECAwQFBgcICQoLDA0ODw");
  assert.equal(Object.keys(room.responses).length, 24);

  const schedules = core.roomSchedules(room);
  assert.equal(schedules.length, 24);
  assert.equal(schedules[23].remoteId, "uid-23");
  assert.equal(schedules[0].remoteId, "uid-0");
  assert.equal(schedules[0].title, "참여자 1");
  assert.equal(schedules[0].timezone, "Asia/Seoul");
  assert.equal(schedules[0].startHour, 8);
  assert.equal(schedules[0].startDate, "2026-07-20");
  assert.equal(schedules[0].slots.length, 28);

  responses["bad-response"] = { nickname: "잘못된 응답", slots: "invalid" };
  assert.throws(() => core.normalizeRoomSnapshot(validRoom({ responses }), "AAECAwQFBgcICQoLDA0ODw"));
  assert.throws(() => core.normalizeRoomSnapshot(validRoom({ version: 2 }), "AAECAwQFBgcICQoLDA0ODw"));
});

test("날짜 없는 기존 방은 계속 열리고 날짜와 저장 요일이 다른 방은 거절한다", () => {
  const legacy = core.normalizeRoomSnapshot(validRoom(), "AAECAwQFBgcICQoLDA0ODw");
  assert.equal(legacy.startDate, undefined);
  assert.equal(legacy.startDay, 0);
  assert.throws(() => core.normalizeRoomSnapshot(validRoom({
    startDate: "2026-07-22",
    startDay: 0,
  }), "AAECAwQFBgcICQoLDA0ODw"));
});

test("방 공유 URL은 기존 query와 hash를 버리고 room ID 하나만 남긴다", () => {
  const roomId = "AAECAwQFBgcICQoLDA0ODw";
  assert.equal(
    core.makeRoomUrl("https://example.test/schedule-maker/room.html?old=1#data", roomId),
    `https://example.test/schedule-maker/room.html?r=${roomId}`,
  );
});

test("Firebase 연결 여부는 공개 웹 설정 네 항목만 검사한다", () => {
  assert.equal(core.firebaseConfigReady({
    apiKey: "api-key",
    authDomain: "project.firebaseapp.com",
    projectId: "project",
    appId: "app-id",
  }), true);
  assert.equal(core.firebaseConfigReady({
    apiKey: "",
    authDomain: "project.firebaseapp.com",
    projectId: "project",
    appId: "app-id",
  }), false);
});

test("온라인 방 페이지는 noindex와 공개 설정·Firebase 모듈 로드 순서를 유지한다", () => {
  const html = fs.readFileSync(path.join(ROOT, "schedule-maker/room.html"), "utf8");
  assert.match(html, /<meta name="robots" content="noindex, follow"\s*\/>/);
  assert.match(html, /id="onlineGoogleSignInButton"/);
  assert.match(html, /id="onlineGoogleSignOutButton"/);
  assert.match(html, /id="onlineOwnedRoomsLink" href="\.\/room\.html\?view=mine"/);
  assert.match(html, /id="onlineRoomCreateForm"/);
  assert.match(html, /id="onlineCreateStartDate"[^>]*type="date"/);
  assert.match(html, /id="onlineCreateThisWeekButton"/);
  assert.match(html, /id="onlineCreateNextWeekButton"/);
  assert.match(html, /id="onlineCreateDateRange"/);
  assert.match(html, /id="onlineRoomPeriod"/);
  assert.match(html, /id="onlineOwnedRoomsSection"/);
  assert.match(html, /id="onlineOwnedRoomTemplate"/);
  assert.match(html, /id="onlineSaveResponseButton"/);
  assert.match(html, /id="compareGrid"/);
  assert.match(html, /닉네임과 선택한 시간은 Firebase에 저장됩니다/);

  const coreIndex = html.indexOf('src="online-room-core.js"');
  const configIndex = html.indexOf('src="firebase-config.js"');
  const appIndex = html.indexOf('src="app.js"');
  const pageIndex = html.indexOf('src="room-page.js"');
  assert.ok(coreIndex < configIndex && configIndex < appIndex && appIndex < pageIndex);
});

test("공개 Firebase 설정에는 서비스 계정 비공개 키가 없다", () => {
  const config = fs.readFileSync(path.join(ROOT, "schedule-maker/firebase-config.js"), "utf8");
  assert.match(config, /apiKey/);
  assert.doesNotMatch(config, /private_key|service_account|client_email/i);
});

test("Firebase 방 저장소는 Google 방장과 익명 참여자를 분리하고 본인 방만 조회한다", () => {
  const store = fs.readFileSync(path.join(ROOT, "schedule-maker/firebase-room-store.js"), "utf8");
  const page = fs.readFileSync(path.join(ROOT, "schedule-maker/room-page.js"), "utf8");

  assert.match(store, /linkWithPopup/);
  assert.match(store, /signInWithPopup/);
  assert.match(store, /signInWithCredential/);
  assert.match(store, /get user\(\)\s*{\s*return auth\.currentUser;/);
  assert.doesNotMatch(store, /const user = auth\.currentUser \|\|/);
  assert.match(store, /where\("ownerUid", "==", user\.uid\)/);
  assert.match(store, /orderBy\("createdAt", "desc"\)/);
  assert.match(store, /limit\(OWNED_ROOM_LIMIT\)/);
  assert.match(page, /ensureAnonymous: Boolean\(requestedRoom\)/);
  assert.match(page, /requestParameters\.get\("view"\) === "mine"/);
  assert.match(page, /store\.signInCreatorWithGoogle\(\)/);
  assert.match(page, /store\.signOutCreator\(\{ ensureAnonymous: Boolean\(currentRoomId\) \}\)/);
  assert.match(page, /익명 .*을 보호하기 위해 Google 계정 전환을 중단했어요/);
});

test("Firestore Rules는 인원 제한 없이 Google 방장 목록과 본인 응답 수정 권한을 검사한다", () => {
  const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
  const indexes = fs.readFileSync(path.join(ROOT, "firestore.indexes.json"), "utf8");
  const firebase = fs.readFileSync(path.join(ROOT, "firebase.json"), "utf8");
  assert.match(rules, /function googleAccount\(\)/);
  assert.match(rules, /'google\.com' in request\.auth\.token\.firebase\.identities/);
  assert.match(rules, /allow list:\s*if googleAccount\(\)\s*&&\s*resource\.data\.ownerUid == request\.auth\.uid\s*&&\s*request\.query\.limit <= 30;/);
  assert.match(rules, /allow create:\s*if googleAccount\(\)/);
  assert.match(rules, /'startDate' in request\.resource\.data/);
  assert.match(rules, /!\('startDate' in data\)/);
  assert.match(rules, /data\.startDate\.matches/);
  const requiredRoomKeys = rules.match(/data\.keys\(\)\.hasAll\(\[([\s\S]*?)\]\)/)?.[1] || "";
  const allowedRoomKeys = rules.match(/data\.keys\(\)\.hasOnly\(\[([\s\S]*?)\]\)/)?.[1] || "";
  const ownerMetadataChange = rules.match(/function ownerMetadataChange\(\) \{([\s\S]*?)\n      \}/)?.[1] || "";
  assert.doesNotMatch(requiredRoomKeys, /startDate/, "기존 날짜 없는 방도 계속 검증을 통과해야 한다");
  assert.match(allowedRoomKeys, /startDate/);
  assert.doesNotMatch(ownerMetadataChange, /startDate/, "기간 시작일은 방 생성 후 바꿀 수 없어야 한다");
  const roomValidation = rules.slice(rules.indexOf("function validRoom(data)"), rules.indexOf("function validResponse(data)"));
  assert.doesNotMatch(roomValidation, /responses\.size\(\)/);
  assert.match(roomValidation, /data\.responses is map/);
  assert.match(rules, /data\.title == data\.title\.trim\(\)/);
  assert.match(rules, /data\.nickname == data\.nickname\.trim\(\)/);
  assert.match(rules, /responseChanges\.hasOnly\(\[request\.auth\.uid\]\)/);
  assert.match(rules, /resource\.data\.locked == false/);
  assert.match(rules, /responseChanges\.addedKeys\(\)\.size\(\) == 0/);
  assert.match(indexes, /"fieldPath": "ownerUid"/);
  assert.match(indexes, /"fieldPath": "createdAt"/);
  assert.match(indexes, /"order": "DESCENDING"/);
  assert.match(firebase, /"indexes": "firestore\.indexes\.json"/);
});

test("9번째 신규 참여자와 24명 방의 기존 참여자는 저장할 수 있고 잠금과 작업 중 상태는 유지한다", () => {
  const page = fs.readFileSync(path.join(ROOT, "schedule-maker/room-page.js"), "utf8");
  const controls = page.slice(page.indexOf("function syncRoomControls("), page.indexOf("function applyRoomSnapshot("));
  const elements = Object.fromEntries([
    "roomOwnerNote", "roomLock", "roomDelete", "roomCopy", "saveResponse", "deleteResponse", "responseStatus", "roomStatus",
  ].map(key => [key, {}]));
  const context = {
    core, elements,
    currentRoom: validRoom({ responses: Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`uid-${index}`, validResponse(index)])) }),
    store: { user: { uid: "uid-8" } },
    actionBusy: false, authBusy: false, editorDirty: false,
    currentSnapshotMetadata: {},
    document: { body: { classList: { toggle() {} } } },
    EonjepyoApp: { setScheduleReadOnly(value) { context.readOnly = value; } },
    googleAccountConnected: () => true,
    setStatus: (element, message) => { element.textContent = message; },
    shortTime: () => "12:00",
    syncParticipantRemoveButtons() {}, syncAuthControls() {},
  };
  vm.runInNewContext(controls, context);
  context.syncRoomControls();
  assert.equal(elements.saveResponse.disabled, false, "9번째 신규 참여자가 저장할 수 있어야 한다");
  assert.equal(context.readOnly, false);
  context.currentRoom.responses = Object.fromEntries(Array.from({ length: 24 }, (_, index) => [`uid-${index}`, validResponse(index)]));
  context.syncRoomControls();
  assert.equal(elements.saveResponse.disabled, false, "24명 방의 기존 응답도 수정할 수 있어야 한다");
  assert.equal(elements.deleteResponse.hidden, false);
  context.currentRoom.locked = true;
  context.syncRoomControls();
  assert.equal(elements.saveResponse.disabled, true);
  assert.equal(context.readOnly, true);
  context.currentRoom.locked = false;
  context.actionBusy = true;
  context.syncRoomControls();
  assert.equal(elements.saveResponse.disabled, true);
  context.actionBusy = false;
  context.authBusy = true;
  context.syncRoomControls();
  assert.equal(elements.saveResponse.disabled, true);
  context.authBusy = false;
  context.store.user = null;
  context.syncRoomControls();
  assert.equal(elements.saveResponse.disabled, true);
  assert.equal(context.readOnly, true);
});
