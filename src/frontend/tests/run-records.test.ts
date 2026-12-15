import assert from 'node:assert/strict'
import test from 'node:test'
import { formatRunDistance, packRoute, unpackRoute, signalReady, summarizeRun, runKm, runPace, runTime } from '../src/features/running/runRecords'
import type { RunSession } from '../src/platform/run'

const session: RunSession = { id: 'private-id', state: 'finished', startedAt: 1777777777000,
  endedAt: 1777778637000, elapsedMs: 815002, accuracy: 20, fixAgeMs: 5000 }
const route = [[{lat: 12.34567891, lon: -1.23456789, accuracy: 3, segment: 0, t: 1},
  {lat: 12.34579891, lon: -1.23456789, accuracy: 3, segment: 0, t: 8000}]]

test('跑步摘要按白名单保留，分段毫秒之和等于扣除暂停后的总时长', () => {
  const summary = summarizeRun(session, {
    segments:route, gaps:1, rejected:9, distanceM:2550, recentPaceMs:301000,
    splits:[{meters:1000,durationMs:310000.45},{meters:1000,durationMs:321000.45},{meters:550,durationMs:184001.1}],
  })
  assert.deepEqual(Object.keys(summary).sort(), ['date','distanceM','durationMs','endedAt','gaps','splits','startedAt'])
  assert.deepEqual(summary.splits.map(split=>split.durationMs), [310000,321001,184001])
  assert.equal(summary.splits.reduce((total, row)=>total+row.durationMs,0),session.elapsedMs)
  assert.doesNotMatch(JSON.stringify(summary), /12\.345|private-id|lat|lon|accuracy|segment|fixAgeMs|recentPace/)
  assert.throws(()=>summarizeRun({...session,state:'paused'}, {segments:[],gaps:0,rejected:0,distanceM:1,splits:[]}))
})
test('起跑要求定位在五秒内，报告水平精度不超过二十米', () => {
  assert(signalReady(session))
  for (const change of [{accuracy:0},{accuracy:20.001},{fixAgeMs:5001},{fixAgeMs:-1},{accuracy:NaN},{fixAgeMs:undefined}]) {
    assert.equal(signalReady({...session,...change}),false)
  }
})
test('本机路线编码保留分段，不保留精度、速度和原始时间，拒绝损坏路线', () => {
  const data = packRoute([...route,...route])
  assert.equal(unpackRoute(data).length,2)
  assert.deepEqual(unpackRoute(data)[0][0],{lat:12.345679,lon:-1.234568})
  assert.doesNotMatch(data,/accuracy|speed|segment/)
  for (const invalid of ['bad','null','[[]]','[[[0,0],[91000000,0]]]','[[[0,0],[0,"2"]]]']) assert.throws(()=>unpackRoute(invalid))
})
test('时间、公里与非整公里配速统一展示', () => {
  assert.equal(runTime(3661001),'01:01:01')
  assert.equal(runKm(1098),'1.10')
  assert.equal(runPace(150000,500),'5′00″')
  assert.equal(runPace(undefined),'–′––″')
})

test('实测距离保留小于一米标记，达到一千米时才切换公里单位', () => {
  assert.deepEqual(formatRunDistance(0), { amount: '0', unit: '米' })
  assert.deepEqual(formatRunDistance(0.99), { amount: '<1', unit: '米' })
  assert.deepEqual(formatRunDistance(1), { amount: '1', unit: '米' })
  assert.deepEqual(formatRunDistance(145.6), { amount: '146', unit: '米' })
  assert.deepEqual(formatRunDistance(999.5), { amount: '999', unit: '米' })
  assert.deepEqual(formatRunDistance(999.99), { amount: '999', unit: '米' })
  assert.deepEqual(formatRunDistance(1_000), { amount: '1.00', unit: '公里' })
})
