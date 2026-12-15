import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";

let server;
let endpoint;

before(async () => {
  // Порт 0 позволяет ОС выбрать свободный порт для этого прогона.
  process.env.PORT = "0";
  ({ server } = await import("./server.mjs"));
  if (!server.listening) await once(server, "listening");
  endpoint = "http://127.0.0.1:" + server.address().port + "/api/triage";
});

after(() => server?.close());

async function post(body, expectedStatus) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(3000),
  });
  assert.equal(response.status, expectedStatus);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json(?:\s*;|$)/i);
  return response.json();
}

function postTriage(text) {
  return post(JSON.stringify({ text }), 200);
}

function assertReady(result, topic) {
  assert.deepEqual(Object.keys(result).sort(), ["draft", "status", "topic"]);
  assert.equal(result.status, "ready");
  assert.equal(result.topic, topic);
  assert.equal(typeof result.draft, "string");
  assert.ok(result.draft.trim());
}

for (const [name, body] of [
  ["пустое тело", ""],
  ["битый JSON", '{"text":'],
  ["null вместо объекта", "null"],
  ["нет поля text", "{}"],
  ["пустая строка", JSON.stringify({ text: "" })],
  ["только пробельные символы", JSON.stringify({ text: " \t\n " })],
  ["null", JSON.stringify({ text: null })],
  ["число", JSON.stringify({ text: 42 })],
  ["логическое значение", JSON.stringify({ text: true })],
  ["массив", JSON.stringify({ text: ["цена"] })],
  ["объект", JSON.stringify({ text: {} })],
]) {
  test("400 invalid_input — " + name, async () => {
    assert.deepEqual(await post(body, 400), { status: "invalid_input" });
  });
}

for (const [text, topic] of [
  ["Когда доставка?", "delivery"],
  ["Какая цена подписки?", "pricing"],
  ["Здравствуйте!", "other"],
]) {
  test("200 ready — " + topic, async () => {
    assertReady(await postTriage(text), topic);
  });
}

const manualReview = { status: "manual_review", topic: null, draft: null };

for (const text of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test("200 manual_review — " + text, async () => {
    assert.deepEqual(await postTriage(text), manualReview);
  });
}

test("200 manual_review — [timeout] прерывает ожидание модели", async () => {
  const start = performance.now();
  const result = await postTriage("[timeout]");
  const elapsed = performance.now() - start;
  assert.deepEqual(result, manualReview);
  // Допуск на HTTP и планировщик. Без отмены имитатор ждёт 1200 мс.
  assert.ok(elapsed >= 280 && elapsed < 600, "Время ответа: " + elapsed + " мс");
});

test("после успешной заявки сбой не возвращает прежний черновик", async () => {
  const first = await postTriage("Цена?");
  assertReady(first, "pricing");
  const next = await postTriage("[error]");
  assert.deepEqual(next, manualReview);
});

test("сервер задаёт таймаут модели ровно 300 мс", async (t) => {
  // Наблюдаем за вызовами без замены реальных таймеров.
  const timeout = t.mock.method(AbortSignal, "timeout");
  assertReady(await postTriage("Цена?"), "pricing");
  const delays = timeout.mock.calls.map(call => call.arguments[0]);
  // В том же процессе работает HTTP-клиент со своим таймаутом 3000 мс.
  assert.ok(delays.includes(300), "Ожидался таймаут 300 мс, получены: " + delays.join(", "));
});

test("после сбоя следующая заявка успешно обрабатывается", async () => {
  assert.deepEqual(await postTriage("[error]"), manualReview);
  assertReady(await postTriage("Когда доставка?"), "delivery");
});

test("параллельные заявки получают независимые результаты", async () => {
  const [slow, delivery, pricing] = await Promise.all([
    postTriage("[timeout]"),
    postTriage("Когда доставка?"),
    postTriage("Какая цена?"),
  ]);
  assert.deepEqual(slow, manualReview);
  assertReady(delivery, "delivery");
  assertReady(pricing, "pricing");
});
