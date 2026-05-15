import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCsvRows, dedupeByPhone, normalizePhone } from '../../src/services/user-import.service';

test('normalizePhone: format 0 → 62', () => {
  assert.equal(normalizePhone('08123456789'), '628123456789');
});

test('normalizePhone: format 62 dipertahankan', () => {
  assert.equal(normalizePhone('628123456789'), '628123456789');
});

test('normalizePhone: format +62 → 62', () => {
  assert.equal(normalizePhone('+628123456789'), '628123456789');
});

test('normalizePhone: tolak nomor terlalu pendek', () => {
  assert.equal(normalizePhone('62123'), null);
});

test('normalizePhone: tolak nomor non-62', () => {
  assert.equal(normalizePhone('1234567890'), null);
});

test('parseCsvRows: column phone,name (default web)', () => {
  const csv = '08123456789,Andi\n628987654321,Budi\n';
  const { rows, skipped } = parseCsvRows(csv, 'phone,name');
  assert.equal(rows.length, 2);
  assert.equal(skipped.length, 0);
  assert.deepEqual(rows[0], { line: 1, name: 'Andi', phone: '628123456789' });
  assert.deepEqual(rows[1], { line: 2, name: 'Budi', phone: '628987654321' });
});

test('parseCsvRows: column name,phone (CLI legacy)', () => {
  const csv = 'Andi,08123456789\n';
  const { rows } = parseCsvRows(csv, 'name,phone');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Andi');
  assert.equal(rows[0].phone, '628123456789');
});

test('parseCsvRows: lewati baris kosong dan komentar', () => {
  const csv = '\n# komentar\n08123456789,Andi\n';
  const { rows, skipped } = parseCsvRows(csv, 'phone,name');
  assert.equal(rows.length, 1);
  assert.equal(skipped.length, 0);
});

test('parseCsvRows: lapor baris format salah dengan nomor baris', () => {
  const csv = '08123456789,Andi\nbad-line\n';
  const { rows, skipped } = parseCsvRows(csv, 'phone,name');
  assert.equal(rows.length, 1);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].line, 2);
});

test('parseCsvRows: lapor nomor invalid', () => {
  const csv = '123,Andi\n';
  const { rows, skipped } = parseCsvRows(csv, 'phone,name');
  assert.equal(rows.length, 0);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].reason, /tidak valid/);
});

test('parseCsvRows: lapor nama terlalu pendek', () => {
  const csv = '08123456789,A\n';
  const { rows, skipped } = parseCsvRows(csv, 'phone,name');
  assert.equal(rows.length, 0);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].reason, /minimal 2/);
});

test('dedupeByPhone: simpan entry terakhir per phone', () => {
  const deduped = dedupeByPhone([
    { line: 1, name: 'Andi Lama', phone: '628123456789' },
    { line: 2, name: 'Budi', phone: '628987654321' },
    { line: 3, name: 'Andi Baru', phone: '628123456789' },
  ]);
  assert.equal(deduped.length, 2);
  const andi = deduped.find((r) => r.phone === '628123456789');
  assert.equal(andi?.name, 'Andi Baru');
});
