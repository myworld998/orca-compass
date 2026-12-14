import { assert, test } from 'orca/testing'
import { extractGoal, barText } from './goal.mjs'

test('Prefer the stated objective over the opening background', () => {
  assert.equal(extractGoal('背景很长。核心目标：把讲稿压缩到三分钟。保留原稿。'), '把讲稿压缩到三分钟')
})
test('Never mirror credential-like goals in the status bar', () => {
  assert.equal(barText({ status: 'ready', goal: '检查密码管理流程' }).text, '主线')
})
test('Keep an English question and a short Chinese request readable', () => {
  assert.equal(extractGoal('How do I organize a photo shoot?'), 'How do I organize a photo shoot?')
  assert.equal(extractGoal('帮我整理拍摄清单'), '整理拍摄清单')
})
