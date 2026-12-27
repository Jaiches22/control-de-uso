// Lista y formulario de límites. Lo comparten la extensión y la app de Windows: mismo HTML (mismos id),
// distinta forma de hablar con el motor (mensajes de extensión o IPC de Electron).
import { CATEGORIES, CATEGORY_IDS } from './categories.ts';
import { fmtClock, fmtDuration, inFocus, normalizeDomain, SHORTS, type Key, type Limit, type State } from './core.ts';

export interface LimitsStatus { state: State | null; remaining: Record<string, number> }
/** Una app elegible: id es lo que se guarda (proceso .exe o paquete Android) y label lo que se enseña. */
export interface AppChoice { id: string; label: string }
export interface LimitsOptions<S extends LimitsStatus> {
  send: (msg: Record<string, unknown>) => Promise<S>;
  onStatus?: (st: S) => void;
  /** Qué tipo de app se edita en esta pantalla (campo #apps). Sin él, las apps solo se conservan. */
  appKind?: 'win_process' | 'android_package';
  /** Apps para elegir de una lista: las abiertas (Windows) o las instaladas (Android). */
  listApps?: () => Promise<AppChoice[]>;
}

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
function need<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = byId<T>(id);
  if (!node) throw new Error(`Falta #${id}`);
  return node;
}
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** Frase que hay que teclear entera para aflojar un límite. Larga a propósito: da tiempo a pensárselo. */
export const FRICTION_TEXT =
  'Puse este límite para proteger mi tiempo. Cambiarlo ahora es justo lo que quería evitar cuando lo creé. '
  + 'Aun así decido hacerlo, y acepto que mañana tendré más tiempo para perder.';

const squash = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Pide teclear la frase (sin pegar). Devuelve true solo si se escribe entera y se confirma. */
export function confirmByTyping(title: string): Promise<boolean> {
  return new Promise((resolve) => {
    const area = el('textarea', { rows: 5, placeholder: 'Escribe aquí la frase completa' });
    area.id = 'frictionInput';
    const progress = el('p', { className: 'muted' });
    const ok = el('button', { type: 'button', className: 'primary', textContent: 'Confirmar el cambio', disabled: true });
    ok.id = 'frictionOk';
    const cancel = el('button', { type: 'button', textContent: 'Mejor lo dejo como está' });
    cancel.id = 'frictionCancel';
    const quote = el('p', { className: 'quote', textContent: FRICTION_TEXT });
    const modal = el('div', { className: 'modal' }, [
      el('div', { className: 'card' }, [
        el('h2', { textContent: title }),
        el('p', { textContent: 'Para seguir, escribe esta frase tal cual. No se puede pegar.' }),
        quote, area, progress,
        el('p', { className: 'muted', textContent: 'El cambio seguirá sin aplicarse hasta las 00:00.' }),
        el('div', { className: 'row' }, [cancel, ok]),
      ]),
    ]);
    const target = squash(FRICTION_TEXT);
    const update = () => {
      const typed = squash(area.value);
      ok.disabled = typed !== target;
      progress.textContent = typed === target ? 'Frase completa.'
        : target.startsWith(typed) ? `Llevas ${typed.length} de ${target.length} caracteres.`
        : 'No coincide con la frase: revisa lo último que has escrito.';
    };
    for (const ev of ['paste', 'drop']) area.addEventListener(ev, (e) => e.preventDefault());
    for (const ev of ['copy', 'cut']) quote.addEventListener(ev, (e) => e.preventDefault());
    area.addEventListener('input', update);
    const close = (result: boolean) => { modal.remove(); resolve(result); };
    cancel.addEventListener('click', () => close(false));
    ok.addEventListener('click', () => close(true));
    update();
    document.body.append(modal);
    area.focus();
  });
}

/** Botón «Ver» junto al campo de contraseña del login, para comprobar lo que se está escribiendo. */
export function initPasswordToggle(): void {
  const input = byId<HTMLInputElement>('password');
  const btn = byId<HTMLButtonElement>('togglePassword');
  if (!input || !btn) return;
  btn.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.textContent = show ? 'Ocultar' : 'Ver';
    btn.setAttribute('aria-pressed', String(show));
    input.focus();
  });
}

const isShorts = (k: Key) => k.kind === SHORTS.kind && k.value === SHORTS.value;
const isYouTube = (d: string) => d === 'youtube.com' || d.endsWith('.youtube.com');

/** Limpia lo que se escriba como proceso de Windows: 'Spotify.EXE ' -> 'spotify.exe'. */
export function normalizeProcess(input: string): string | null {
  let s = input.trim().toLowerCase().replace(/^.*[\\/]/, '');
  if (!s) return null;
  if (!s.endsWith('.exe')) s += '.exe';
  return /^[^<>:"|?*\s][^<>:"|?*]*\.exe$/.test(s) ? s : null;
}

export function normalizePackage(input: string): string | null {
  const s = input.trim();
  return /^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(s) ? s : null;
}

export function describeTarget(t: Key & { label?: string | null }): string {
  if (isShorts(t)) return 'YouTube Shorts';
  if (t.kind === 'special' && t.value in CATEGORIES) return CATEGORIES[t.value as keyof typeof CATEGORIES].label;
  if (t.kind === 'android_package') return `app Android ${t.label || t.value}`;
  if (t.kind === 'win_process') return `app Windows ${t.label || t.value}`;
  return t.value;
}

export function initLimitsUI<S extends LimitsStatus>(opts: LimitsOptions<S>): { refresh: () => Promise<void>; render: (st: S) => void } {
  let editing: Limit | null = null;
  const appKind = opts.appKind ?? null;
  const appsInput = appKind ? byId<HTMLInputElement>('apps') : null;
  const otherAppKind = appKind === 'win_process' ? 'android_package' : appKind === 'android_package' ? 'win_process' : null;
  const showError = (e: unknown) => { need('error').textContent = e instanceof Error ? e.message : String(e); };

  function render(st: S): void {
    opts.onStatus?.(st);
    const limits = st.state?.limits ?? [];
    const list = need('list');
    list.replaceChildren();
    if (limits.length === 0) list.append(el('p', { className: 'muted', textContent: 'No hay límites todavía.' }));
    for (const l of limits) {
      const left = st.remaining[l.id] ?? l.remaining_seconds;
      const notes: string[] = [];
      if (l.pending_delete) notes.push('Se borra a las 00:00.');
      else if (l.pending_daily_seconds !== null) notes.push(`Sube a ${fmtDuration(l.pending_daily_seconds)} a las 00:00.`);
      const hasPending = l.pending_delete || l.pending_daily_seconds !== null || l.targets.some((t) => t.remove_on);
      const targets = l.targets.map((t) => (t.remove_on ? `${describeTarget(t)} (se quita a las 00:00)` : describeTarget(t)));

      const edit = el('button', { textContent: 'Editar', type: 'button' });
      edit.addEventListener('click', () => startEdit(l));
      const del = el('button', { textContent: 'Borrar', type: 'button' });
      del.addEventListener('click', async () => {
        // Borrar afloja el límite: fuera del margen inicial hay que escribir la frase.
        if (!l.in_grace && !l.pending_delete && !(await confirmByTyping(`Borrar «${l.name}»`))) return;
        void act({ type: 'deleteLimit', id: l.id });
      });
      const buttons: HTMLElement[] = [edit, del];
      if (hasPending) {
        const cancel = el('button', { textContent: 'Cancelar cambios pendientes', type: 'button' });
        cancel.addEventListener('click', () => void act({ type: 'cancelPending', id: l.id }));
        buttons.push(cancel);
      }
      const focused = st.state ? inFocus(l, st.state) : false;
      if (focused) notes.push(`En modo foco hasta las ${fmtClock(st.state!.focus!.ends_at)}.`);
      if (l.allow_extra && l.extra_from) notes.push('El +5 estará disponible a partir de las 00:00.');
      if ((l.weekly_extra_uses ?? 0) > 0) {
        notes.push(`Extras: ${l.weekly_extra_uses} a la semana de ${l.weekly_extra_minutes} min (te quedan ${l.weekly_extras_left ?? 0}).`);
      }
      if (l.pending_weekly_extra_uses != null || l.pending_weekly_extra_minutes != null) {
        notes.push(`Desde las 00:00, extras: ${l.pending_weekly_extra_uses ?? l.weekly_extra_uses} a la semana de ${l.pending_weekly_extra_minutes ?? l.weekly_extra_minutes} min.`);
      }
      if (l.night_block) notes.push('Bloqueado de 23:30 a 8:00 (noches de domingo a jueves).');
      const card = el('div', { className: 'card' }, [
        el('div', { className: 'row' }, [
          el('strong', { textContent: l.name }),
          el('span', { textContent: `${fmtDuration(l.daily_seconds)} al día · ${focused ? 'en foco' : left <= 0 ? 'agotado' : 'quedan ' + fmtDuration(left)}` }),
        ]),
        el('p', { className: 'muted', textContent: targets.length ? targets.join(', ') : 'Sin webs ni apps' }),
        el('p', { className: 'tag', textContent: notes.join(' ') }),
        el('div', {}, buttons.flatMap((b) => [b, ' '])),
      ]);
      list.append(card);
    }
    renderFocus(st);
  }

  // ---- modo foco: bloquear los límites elegidos durante un rato, en todos los dispositivos
  const focusPicked = new Set<string>();
  let focusMinutes = '25';
  function renderFocus(st: S): void {
    const box = byId('focus');
    if (!box) return;
    const limits = st.state?.limits ?? [];
    const active = st.state?.focus && new Date(st.state.focus.ends_at).getTime() > Date.now() ? st.state.focus : null;
    box.replaceChildren();
    if (active) {
      const names = limits.filter((l) => active.limit_ids.includes(l.id)).map((l) => l.name).join(', ');
      box.append(el('p', { className: 'tag', textContent: `Modo foco activo hasta las ${fmtClock(active.ends_at)}: ${names}.` }));
    }
    if (limits.length === 0) {
      box.append(el('p', { className: 'muted', textContent: 'Crea algún límite para poder usar el modo foco.' }));
      return;
    }
    for (const l of limits) {
      const cb = el('input', { type: 'checkbox', checked: focusPicked.has(l.id) });
      cb.addEventListener('change', () => { if (cb.checked) focusPicked.add(l.id); else focusPicked.delete(l.id); });
      box.append(el('label', { className: 'check' }, [cb, ` ${l.name}`]));
    }
    const minutes = el('input', { type: 'number', min: '1', max: '720', step: '1', value: focusMinutes });
    minutes.id = 'focusMinutes';
    minutes.addEventListener('input', () => { focusMinutes = minutes.value; });
    const start = el('button', { type: 'button', className: 'primary', textContent: active ? 'Ampliar el foco' : 'Empezar' });
    start.id = 'focusStart';
    start.addEventListener('click', () => {
      const ids = [...focusPicked].filter((id) => limits.some((l) => l.id === id));
      const mins = Number(minutes.value);
      const focusError = (text: string) => { (byId('focusError') ?? need('error')).textContent = text; };
      focusError('');
      if (ids.length === 0) return focusError('Marca al menos un límite para el modo foco.');
      if (!Number.isInteger(mins) || mins < 1 || mins > 720) return focusError('El foco dura entre 1 y 720 minutos.');
      opts.send({ type: 'startFocus', ids, minutes: mins }).then(
        (st) => { focusPicked.clear(); render(st); },
        (e) => focusError(e instanceof Error ? e.message : String(e)),
      );
    });
    box.append(
      el('label', { textContent: 'Minutos' }), minutes,
      el('p', { className: 'muted', textContent: 'Bloquea lo marcado en todos tus dispositivos. Una vez empezado no se puede cancelar.' }),
      start,
    );
  }

  function startEdit(l: Limit | null): void {
    editing = l;
    need('formTitle').textContent = l ? `Editar «${l.name}»` : 'Nuevo límite';
    need('cancelEdit').hidden = !l;
    need<HTMLInputElement>('name').value = l?.name ?? '';
    need<HTMLInputElement>('minutes').value = l ? String(Math.round(l.daily_seconds / 60)) : '';
    const active = l?.targets.filter((t) => !t.remove_on) ?? [];
    const values = (kind: string) => active.filter((t) => t.kind === kind).map((t) => t.value);
    need<HTMLInputElement>('domains').value = values('domain').join(', ');
    need<HTMLInputElement>('shorts').checked = active.some(isShorts);
    need<HTMLInputElement>('extra').checked = l?.allow_extra ?? false;
    const uses = byId<HTMLInputElement>('extraUses');
    if (uses) uses.value = String(l?.pending_weekly_extra_uses ?? l?.weekly_extra_uses ?? 0);
    const mins = byId<HTMLInputElement>('extraMinutes');
    if (mins) mins.value = String(l?.pending_weekly_extra_minutes ?? l?.weekly_extra_minutes ?? 10);
    const night = byId<HTMLInputElement>('nightBlock');
    if (night) night.checked = l?.night_block ?? false;
    for (const id of CATEGORY_IDS) {
      const cb = byId<HTMLInputElement>(id);
      if (cb) cb.checked = active.some((t) => t.kind === 'special' && t.value === id);
    }
    if (appsInput && appKind) appsInput.value = values(appKind).join(', ');
    const kept = appsInput && otherAppKind ? values(otherAppKind) : [...values('android_package'), ...values('win_process')];
    need('otherTargets').textContent = kept.length ? `También incluye apps (se conservan): ${kept.join(', ')}` : '';
    if (l) need('form').scrollIntoView({ behavior: 'smooth' });
  }

  async function act(msg: Record<string, unknown>): Promise<boolean> {
    need('error').textContent = '';
    try {
      render(await opts.send(msg));
      return true;
    } catch (e) {
      showError(e);
      return false;
    }
  }

  need<HTMLFormElement>('form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const targets: Key[] = [];
    const add = (k: Key) => { if (!targets.some((t) => t.kind === k.kind && t.value === k.value)) targets.push(k); };
    const split = (s: string) => s.split(/[,\n]+/).map((x) => x.trim()).filter(Boolean);

    for (const raw of split(need<HTMLInputElement>('domains').value.replace(/\s+/g, ','))) {
      const d = normalizeDomain(raw);
      if (!d) return showError(`«${raw}» no parece un dominio. Ejemplo: instagram.com`);
      add({ kind: 'domain', value: d });
    }
    const shorts = need<HTMLInputElement>('shorts').checked;
    if (shorts && targets.some((t) => isYouTube(t.value))) {
      return showError('Has puesto youtube.com y además Shorts: así se limita YouTube entero. Para limitar solo Shorts, borra youtube.com de «Webs».');
    }
    if (shorts && appsInput && appKind === 'android_package'
        && appsInput.value.split(',').some((x) => x.trim() === 'com.google.android.youtube')) {
      return showError('Has puesto la app de YouTube y además Shorts: así se limita YouTube entero. Para limitar solo Shorts, quita la app de YouTube.');
    }
    if (shorts) add(SHORTS);
    for (const id of CATEGORY_IDS) {
      if (byId<HTMLInputElement>(id)?.checked) add({ kind: 'special', value: id });
    }
    if (appsInput && appKind) {
      for (const raw of split(appsInput.value)) {
        const p = appKind === 'win_process' ? normalizeProcess(raw) : normalizePackage(raw);
        if (!p) {
          return showError(appKind === 'win_process'
            ? `«${raw}» no parece un programa. Ejemplo: spotify.exe`
            : `«${raw}» no parece una app. Elígela de la lista.`);
        }
        add({ kind: appKind, value: p });
      }
    }
    // Lo que esta pantalla no sabe editar se conserva tal cual.
    for (const t of editing?.targets ?? []) {
      if (t.remove_on) continue;
      const editable = t.kind === 'domain' || t.kind === 'special' || (appsInput && t.kind === appKind);
      if (!editable) add({ kind: t.kind, value: t.value });
    }
    if (targets.length === 0) return showError('Añade al menos una web o una app, o marca YouTube Shorts.');
    const minutes = Number(need<HTMLInputElement>('minutes').value);
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440) return showError('Los minutos tienen que estar entre 0 y 1440.');

    const seconds = Math.round(minutes * 60);
    const num = (id: string, fallback: number) => {
      const v = byId<HTMLInputElement>(id)?.value.trim();
      return v ? Number(v) : fallback;
    };
    const extraUses = num('extraUses', editing?.pending_weekly_extra_uses ?? editing?.weekly_extra_uses ?? 0);
    const extraMinutes = num('extraMinutes', editing?.pending_weekly_extra_minutes ?? editing?.weekly_extra_minutes ?? 10);
    if (!Number.isInteger(extraUses) || extraUses < 0 || extraUses > 7) return showError('Los usos a la semana tienen que estar entre 0 y 7.');
    if (extraUses > 0 && (!Number.isInteger(extraMinutes) || extraMinutes < 1 || extraMinutes > 120)) {
      return showError('Los minutos de cada uso tienen que estar entre 1 y 120.');
    }
    if (editing && !editing.in_grace) {
      const curUses = editing.pending_weekly_extra_uses ?? editing.weekly_extra_uses ?? 0;
      const curMins = editing.pending_weekly_extra_minutes ?? editing.weekly_extra_minutes ?? 10;
      const more = extraUses > curUses || (extraUses > 0 && extraMinutes > curMins);
      if (more && !(await confirmByTyping(`Subir los extras de «${editing.name}» a ${extraUses} a la semana de ${extraMinutes} minutos`))) {
        return;
      }
    }
    const nightOff = editing && !editing.in_grace && editing.night_block && !(byId<HTMLInputElement>('nightBlock')?.checked ?? true);
    if (nightOff && !(await confirmByTyping(`Quitar el bloqueo nocturno de «${editing!.name}» (seguirá hasta mañana a las 8:00)`))) {
      return;
    }
    if (editing && !editing.in_grace && seconds > editing.daily_seconds
        && seconds !== editing.pending_daily_seconds
        && !(await confirmByTyping(`Subir «${editing.name}» de ${fmtDuration(editing.daily_seconds)} a ${fmtDuration(seconds)}`))) {
      return;
    }

    const ok = await act({
      type: 'upsertLimit',
      id: editing?.id ?? null,
      name: need<HTMLInputElement>('name').value.trim(),
      dailySeconds: seconds,
      allowExtra: need<HTMLInputElement>('extra').checked,
      extraUses,
      extraMinutes: Number.isInteger(extraMinutes) && extraMinutes >= 1 && extraMinutes <= 120 ? extraMinutes : 10,
      nightBlock: byId<HTMLInputElement>('nightBlock')?.checked ?? editing?.night_block ?? false,
      targets,
    });
    if (ok) startEdit(null);
  });

  need('cancelEdit').addEventListener('click', () => startEdit(null));

  // Elegir apps de una lista.
  const pick = byId<HTMLButtonElement>('pickApp');
  const openApps = byId('openApps');
  if (pick && openApps && appsInput && opts.listApps) {
    pick.addEventListener('click', async () => {
      openApps.replaceChildren(el('span', { className: 'muted', textContent: 'Buscando apps…' }));
      try {
        const apps = await opts.listApps!();
        openApps.replaceChildren();
        if (apps.length === 0) openApps.append(el('span', { className: 'muted', textContent: 'No he encontrado apps.' }));
        for (const app of apps) {
          const chip = el('button', { type: 'button', className: 'chip', textContent: app.label, title: app.id });
          chip.addEventListener('click', () => {
            const current = appsInput.value.split(',').map((x) => x.trim()).filter(Boolean);
            if (!current.includes(app.id)) current.push(app.id);
            appsInput.value = current.join(', ');
          });
          openApps.append(chip, ' ');
        }
      } catch (e) {
        openApps.replaceChildren();
        showError(e);
      }
    });
  }

  const refresh = async () => { await act({ type: 'refresh' }); };
  setInterval(() => { if (!editing) void opts.send({ type: 'status' }).then(render, () => undefined); }, 15_000);
  return { refresh, render };
}
