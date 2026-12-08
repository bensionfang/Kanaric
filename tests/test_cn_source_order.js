const assert = require('assert');
const { cnSourceOrder, acceptCnResult } = require('../web-app/cn-source-order');

assert.deepStrictEqual(cnSourceOrder('QQMusic'), ['QQMusic', 'NetEase', 'Kugou']);
assert.deepStrictEqual(cnSourceOrder('NetEase'), ['QQMusic', 'NetEase', 'Kugou']);
assert.deepStrictEqual(cnSourceOrder('Kugou'), ['QQMusic', 'Kugou', 'NetEase']);
assert.deepStrictEqual(cnSourceOrder('Lrclib'), [], '非中國來源的偏好直接走 fallback');

assert.strictEqual(acceptCnResult('QQMusic', { source: 'QQMusic', word: true }), true, 'QQ 帶逐字就收');
assert.strictEqual(acceptCnResult('QQMusic', { source: 'NetEase', word: false }), false, 'QQ 內部掉到別家不能冒充 QQ');
assert.strictEqual(acceptCnResult('QQMusic', { source: 'QQMusic', word: false }), false, 'QQ 沒逐字讓給偏好來源');
assert.strictEqual(acceptCnResult('NetEase', { source: 'NetEase', word: false }), true);

console.log('test_cn_source_order: OK');
