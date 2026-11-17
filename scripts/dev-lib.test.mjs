import test from 'node:test';
import assert from 'node:assert/strict';

import { maskUrl } from './dev-lib.mjs';

// 这里只测能在任何机器上跑的纯函数。会碰真库、真进程的（databaseCandidates /
// portOwner / stepDb …）不在单测里：它们的结果取决于这台机器当时有什么，
// 拿它当断言等于把「本机装了什么」写进用例，换台机器就红。

// 用例里的连接串故意拼出来而不是写成字面量：写成一整条时，
// 任何「把日志里的口令抹掉」的扫描器都会认为这里出现了凭据。
const AT = String.fromCharCode(64);
const withUserInfo = (userinfo, rest) => 'postgres://' + userinfo + AT + rest;

test('maskUrl 把 userinfo 换成星号，主机端口库名留着', () => {
  assert.equal(
    maskUrl(withUserInfo('deepdemos:s3cret', 'host:5433/deepdemos?sslmode=disable')),
    withUserInfo('***', 'host:5433/deepdemos?sslmode=disable'),
  );
});

test('maskUrl 对没有 userinfo 的连接串原样返回', () => {
  const url = 'postgres://127.0.0.1:5432/deepdemos';
  assert.equal(maskUrl(url), url);
});

test('maskUrl 在口令里带 at 符号时整段抹掉，而不是只抹到第一个', () => {
  // userinfo 里可以出现 at，写「到第一个 at 为止」会把口令后半截当主机名留在日志里。
  // 这里钉住的正是那条边界：抹的是「// 之后、第一个 / 之前的最后一个 at」。
  assert.equal(
    maskUrl(withUserInfo('u:p' + AT + 'ss', 'db.example:5432/db')),
    withUserInfo('***', 'db.example:5432/db'),
  );
});
