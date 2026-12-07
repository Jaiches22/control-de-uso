import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addPending, creditedSeconds, effectiveRemaining, keysFor, limitMatches, madridDay, normalizeDomain,
  type Limit, type Pending, type State,
} from '../../shared/core.ts';
import { normalizePackage, normalizeProcess } from '../../shared/limits-ui.ts';

const limit = (name: string, daily: number, remaining: number, targets: [string, string][]): Limit => ({
  id: name, name, daily_seconds: daily, used_seconds: daily - remaining, remaining_seconds: remaining,
  allow_extra: false, pending_daily_seconds: null, pending_delete: false, pending_effective: null,
  targets: targets.map(([kind, value]) => ({ kind: kind as never, value, remove_on: null })),
});

test('normalizeDomain', () => {
  assert.equal(normalizeDomain(' https://www.Instagram.com/reels/?x=1 '), 'instagram.com');
  assert.equal(normalizeDomain('m.youtube.com'), 'm.youtube.com');
  assert.equal(normalizeDomain('localhost'), null);
  assert.equal(normalizeDomain('no es un dominio'), null);
});

test('keysFor', () => {
  assert.deepEqual(keysFor('https://www.instagram.com/p/abc'), [{ kind: 'domain', value: 'instagram.com' }]);
  assert.deepEqual(keysFor('https://www.youtube.com/watch?v=1'), [{ kind: 'domain', value: 'youtube.com' }]);
  assert.deepEqual(keysFor('https://m.youtube.com/shorts/abc'), [
    { kind: 'domain', value: 'm.youtube.com' }, { kind: 'special', value: 'youtube_shorts' },
  ]);
  assert.equal(keysFor('chrome-extension://abc/blocked.html'), null);
  assert.equal(keysFor('brave://settings'), null);
});

test('un dominio cubre sus subdominios pero no dominios parecidos', () => {
  const ig = limit('Instagram', 720, 720, [['domain', 'instagram.com']]);
  assert.ok(limitMatches(ig, keysFor('https://instagram.com/')!));
  assert.ok(limitMatches(ig, keysFor('https://help.instagram.com/')!));
  assert.ok(!limitMatches(ig, keysFor('https://notinstagram.com/')!));
});

test('Shorts se limita sin tocar el resto de YouTube', () => {
  const shorts = limit('Shorts', 300, 300, [['special', 'youtube_shorts']]);
  assert.ok(limitMatches(shorts, keysFor('https://www.youtube.com/shorts/x')!));
  assert.ok(!limitMatches(shorts, keysFor('https://www.youtube.com/watch?v=x')!));
  assert.ok(!limitMatches(shorts, keysFor('https://www.youtube.com/')!));
});

test('effectiveRemaining descuenta lo pendiente de hoy y se reinicia al cambiar de día', () => {
  const ig = limit('Instagram', 720, 100, [['domain', 'instagram.com']]);
  const state: State = { day: '2026-11-14', server_time: '', resets_at: '', limits: [ig] };
  const pending: Pending = {};
  addPending(pending, keysFor('https://www.instagram.com/')!, 30, '2026-11-14');
  addPending(pending, keysFor('https://www.instagram.com/')!, 20, '2026-11-14');
  addPending(pending, keysFor('https://example.com/')!, 999, '2026-11-14');
  assert.equal(Object.keys(pending).length, 2);
  assert.equal(effectiveRemaining(ig, state, pending, '2026-11-14'), 50);
  addPending(pending, keysFor('https://www.instagram.com/')!, 500, '2026-11-14');
  assert.equal(effectiveRemaining(ig, state, pending, '2026-11-14'), 0);
  assert.equal(effectiveRemaining(ig, state, {}, '2026-11-15'), 720);
});

test('un Short cuenta una sola vez aunque el límite incluya youtube.com y Shorts', () => {
  const yt = limit('YT', 600, 600, [['domain', 'youtube.com'], ['special', 'youtube_shorts']]);
  const state: State = { day: 'd', server_time: '', resets_at: '', limits: [yt] };
  const pending: Pending = {};
  addPending(pending, keysFor('https://www.youtube.com/shorts/x')!, 40, 'd');
  assert.equal(effectiveRemaining(yt, state, pending, 'd'), 560);
  assert.deepEqual(Object.values(pending)[0].also, [{ kind: 'special', value: 'youtube_shorts' }]);
});

test('creditedSeconds ignora huecos de suspensión', () => {
  assert.equal(creditedSeconds(900), 0);
  assert.equal(creditedSeconds(30_400), 30);
  assert.equal(creditedSeconds(75_000), 60);
  assert.equal(creditedSeconds(3_600_000), 0);
});

test('madridDay cambia a medianoche de Madrid', () => {
  assert.equal(madridDay(new Date('2026-11-14T22:59:59Z')), '2026-11-14');
  assert.equal(madridDay(new Date('2026-11-14T23:00:00Z')), '2026-11-15');
  assert.equal(madridDay(new Date('2026-07-01T21:59:59Z')), '2026-07-01');
  assert.equal(madridDay(new Date('2026-07-01T22:00:00Z')), '2026-07-02');
});

test('normalizeProcess', () => {
  assert.equal(normalizeProcess(' Spotify.EXE '), 'spotify.exe');
  assert.equal(normalizeProcess('C:\\Program Files\\Steam\\steam.exe'), 'steam.exe');
  assert.equal(normalizeProcess('discord'), 'discord.exe');
  assert.equal(normalizeProcess('   '), null);
  assert.equal(normalizePackage('com.instagram.android'), 'com.instagram.android');
  assert.equal(normalizePackage('Instagram'), null);
});

test('normalizeDevice unifica los nombres habituales', async () => {
  const { normalizeDevice } = await import('../../shared/core.ts');
  assert.equal(normalizeDevice(' Portatil '), 'Portátil');
  assert.equal(normalizeDevice('portátil'), 'Portátil');
  assert.equal(normalizeDevice('pc'), 'PC');
  assert.equal(normalizeDevice('movil'), 'Móvil');
  assert.equal(normalizeDevice('Tablet de casa'), 'Tablet de casa');
});

test('nightBlockUntil: de 23:30 a 8:00 (Madrid) las noches de domingo a jueves', async () => {
  const { nightBlockUntil } = await import('../../shared/core.ts');
  const l = { night_block: true } as Limit;
  const t = (iso: string) => Date.parse(iso);
  // Diciembre: Madrid = UTC+1
  assert.equal(nightBlockUntil(l, t('2026-12-07T06:30:00Z')), t('2026-12-07T07:00:00Z')); // lunes 7:30
  assert.equal(nightBlockUntil(l, t('2026-12-06T22:35:00Z')), t('2026-12-07T07:00:00Z')); // domingo 23:35
  assert.equal(nightBlockUntil(l, t('2026-12-06T22:25:00Z')), 0); // domingo 23:25
  assert.equal(nightBlockUntil(l, t('2026-12-06T23:05:00Z')), t('2026-12-07T07:00:00Z')); // lunes 0:05
  assert.equal(nightBlockUntil(l, t('2026-12-10T22:45:00Z')), t('2026-12-11T07:00:00Z')); // jueves 23:45
  assert.equal(nightBlockUntil(l, t('2026-12-11T00:30:00Z')), t('2026-12-11T07:00:00Z')); // viernes 1:30
  assert.equal(nightBlockUntil(l, t('2026-12-11T22:45:00Z')), 0); // viernes 23:45
  assert.equal(nightBlockUntil(l, t('2026-12-11T23:30:00Z')), 0); // sábado 0:30
  assert.equal(nightBlockUntil(l, t('2026-12-12T22:45:00Z')), 0); // sábado 23:45
  assert.equal(nightBlockUntil(l, t('2026-12-13T02:00:00Z')), 0); // domingo 3:00
  assert.equal(nightBlockUntil(l, t('2026-12-07T07:00:00Z')), 0); // lunes 8:00
  assert.equal(nightBlockUntil(l, t('2026-12-07T22:00:00Z')), 0); // lunes 23:00
  assert.equal(nightBlockUntil({ night_block: false } as Limit, t('2026-12-07T01:00:00Z')), 0);
  // Verano: Madrid = UTC+2
  assert.equal(nightBlockUntil(l, t('2027-07-05T05:00:00Z')), t('2027-07-05T06:00:00Z')); // lunes 7:00
  assert.equal(nightBlockUntil(l, t('2027-07-04T21:40:00Z')), t('2027-07-05T06:00:00Z')); // domingo 23:40
});

test('effectiveRemaining es 0 durante el bloqueo nocturno', async () => {
  const { effectiveRemaining } = await import('../../shared/core.ts');
  const l = { id: 'a', name: 'I', daily_seconds: 1500, remaining_seconds: 1500, night_block: true, targets: [] } as unknown as Limit;
  const st = { day: '2026-12-07', limits: [l] } as unknown as State;
  assert.equal(effectiveRemaining(l, st, {}, '2026-12-07', Date.parse('2026-12-07T06:00:00Z')), 0);
  assert.equal(effectiveRemaining(l, st, {}, '2026-12-07', Date.parse('2026-12-07T08:00:00Z')), 1500);
});
