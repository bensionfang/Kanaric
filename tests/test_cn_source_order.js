const assert = require('assert');
const { cnSourceOrder, acceptCnResult } = require('../web-app/lib/cn-source-order');

assert.deepStrictEqual(cnSourceOrder('QQMusic'), ['QQMusic', 'NetEase', 'Kugou']);
assert.deepStrictEqual(cnSourceOrder('NetEase'), ['QQMusic', 'NetEase', 'Kugou']);
assert.deepStrictEqual(cnSourceOrder('Kugou'), ['QQMusic', 'Kugou', 'NetEase']);
assert.deepStrictEqual(cnSourceOrder('Lrclib'), [], '非中國來源的偏好直接走 fallback');

assert.strictEqual(acceptCnResult('QQMusic', { source: 'QQMusic', word: true }), true, 'QQ 帶逐字就收');
assert.strictEqual(acceptCnResult('QQMusic', { source: 'NetEase', word: false }, 'Kugou'), false, '偏好不是網易:照樣去問偏好的那家');
assert.strictEqual(acceptCnResult('QQMusic', { source: 'NetEase', word: false }, 'NetEase'), true, '掉到的剛好是偏好來源:不重問');
assert.strictEqual(acceptCnResult('QQMusic', { source: 'Kugou', word: false }, 'NetEase'), true, '掉到最後一家 = 前面都沒有');
assert.strictEqual(acceptCnResult('QQMusic', { source: 'QQMusic', word: false }, 'QQMusic'), true, '偏好就是 QQ:沒逐字也收');
assert.strictEqual(acceptCnResult('QQMusic', { source: 'QQMusic', word: false }, 'NetEase'), false, 'QQ 沒逐字讓給偏好來源');
assert.strictEqual(acceptCnResult('NetEase', { source: 'NetEase', word: false }), true);

console.log('test_cn_source_order: OK');
