import assert from 'node:assert/strict';
import test from 'node:test';
import { mealContentsChanged, type MealEditorContents } from '../src/features/meals/mealDrafts';
import { collectMealDetails, mealReviewQuestions } from '../src/features/meals/mealReview';

test('明确的麻辣烫占比、汤底、饮汤量和称重在核对时保留原文', () => {
  const rows = [{ food: '麻辣烫', amount: '', note: '食材净重 480g（不含汤），菜占一半，粉占四分之一，肥牛和豆腐占四分之一，汤底：清汤（没喝）' }];
  assert.deepEqual(mealReviewQuestions(rows), []);
  assert.deepEqual(collectMealDetails(rows, [], true), []);
});

test('包装规格和口味不能代替吃下的份量或配料，未知细节可集中提交', () => {
  const rows = [
    { food: '麻辣烫', amount: '', note: '牛肉味，500 克餐盒装，清汤底' },
    { food: '无糖豆浆', amount: '半瓶', note: '500 毫升瓶装' },
  ];
  const questions = mealReviewQuestions(rows);
  assert.deepEqual(questions.map(({ rowIndex, kind }) => [rowIndex, kind]), [[0, 'portion'], [0, 'ingredients'], [0, 'preparation']]);
  assert.equal(questions[2].label, '喝了多少汤？');
  assert.deepEqual(collectMealDetails(rows, [{ rowIndex: 0, kind: 'portion', answer: ' 350 克 ' }], true), [
    { rowIndex: 0, kind: 'portion', answer: '350 克' },
    { rowIndex: 0, kind: 'ingredients', answer: '不清楚' },
    { rowIndex: 0, kind: 'preparation', answer: '不清楚' },
  ]);
});

test('餐食返回时区分未改动、原文更新和补充核对细节', () => {
  const baseline: MealEditorContents = {
    input: { date: '2026-12-12', mealType: 'lunch', rows: [{ food: '麻辣烫', amount: '', note: '' }] },
    details: [{ rowIndex: 0, kind: 'portion', answer: '一小碗食材' }],
  };
  const draft = structuredClone(baseline);
  draft.input.rows.push({ food: '', amount: ' ', note: '' });
  assert.equal(mealContentsChanged(draft, baseline), false);
  draft.input.rows[0].amount = '一小碗';
  assert.equal(mealContentsChanged(draft, baseline), true);
  draft.input.rows[0].amount = '';
  draft.details![0].answer = '一大碗食材';
  assert.equal(mealContentsChanged(draft, baseline), true);
  draft.details![0].answer = '一小碗食材';
  assert.equal(mealContentsChanged(draft, baseline), false);
  draft.input.mealType = 'dinner';
  assert.equal(mealContentsChanged(draft, baseline), true);
});
