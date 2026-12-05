// Адрес базы для интеграционных тестов. Тесты перед каждым тестом делают TRUNCATE
// всех таблиц, поэтому им нельзя давать рабочую базу бота.
//
// TEST_DATABASE_URL из .env, а если его нет — DATABASE_URL с именем базы
// «<имя>_test» на том же сервере.
'use strict';

require('dotenv').config({ quiet: true });

function testDatabaseUrl() {
  const mainUrl = process.env.DATABASE_URL;
  if (!mainUrl && !process.env.TEST_DATABASE_URL) {
    throw new Error('Нет ни DATABASE_URL, ни TEST_DATABASE_URL — заполните .env');
  }

  let testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) {
    const url = new URL(mainUrl);
    url.pathname = `${url.pathname}_test`;
    testUrl = url.toString();
  }

  if (mainUrl && sameDatabase(mainUrl, testUrl)) {
    throw new Error('TEST_DATABASE_URL указывает на рабочую базу (DATABASE_URL): тесты её очистят');
  }
  return testUrl;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function sameDatabase(a, b) {
  const key = (u) => {
    const url = new URL(u);
    const host = LOOPBACK.has(url.hostname.toLowerCase()) ? 'loopback' : url.hostname.toLowerCase();
    return `${host}:${url.port || '5432'}/${decodeURIComponent(url.pathname.slice(1))}`;
  };
  return key(a) === key(b);
}

module.exports = { testDatabaseUrl };
