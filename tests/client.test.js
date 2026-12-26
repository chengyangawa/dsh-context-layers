import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import vm from 'node:vm';

const code = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const policy = { complexity: 'standard', memoryScope: 'session', source: 'global', workspaceDefault: null, workspaceAvailable: true };
const wrap = (status = policy) => ({ ok: true, value: { commandId: 'command-id', result: { kind: 'success', text: JSON.stringify(status) } } });

// Exercise the loaded client transport and slot registration, not a mock render of the GUI.
function mount(execute, { getForm, catalog } = {}) {
  let client;
  const slots = new Map();
  const locales = new Map();
  const effects = [];
  vm.runInNewContext(code, { window: { __ModuleLoader__: { load: (value) => { client = value; } } } });
  assert.equal(client.id, manifest.name);
  const runtime = client.factory((id) => {
    assert.equal(id, 'react');
    return { Fragment: Symbol('fragment'), createElement: (type, props, ...children) => ({ type, props, children }),
      useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot() };
  });
  assert(runtime.inject.includes('remote.commands'));
  const ctx = {
    effect: (apply) => effects.push(apply()),
    locale: { register(namespace, id, dictionary) {
      locales.set(id, [namespace, dictionary]);
      return () => locales.delete(id);
    } },
    slots: {
      inject: (name, apply) => {
        assert.match(name, /^(conversation\.(input\.model\.(options|pane)|chat\.commandview)|settings\.section)$/);
        return apply();
      },
      register: (spec, component) => {
        assert.equal(typeof component, 'function');
        slots.set(spec.name, { spec, component });
      },
    },
    remote: { commands: { execute }, models: { catalog } },
    configForms: { get: getForm, whileServed: (namespaces, register) => {
      assert.deepEqual([...namespaces], ['context-layers-policy']);
      return register();
    } },
  };
  ctx.locale.bind = namespace => key => locales.get('zh')?.[1][key];
  ctx.inject = (services, activate) => {
    assert.deepEqual([...services], ['configForms', 'remote.models']);
    if (getForm && catalog) activate(ctx);
  };
  runtime.apply(ctx);
  const menu = slots.get('conversation.input.model.options');
  const pane = slots.get('conversation.input.model.pane');
  return { of: id => pane.spec.inject(id).request, menu, pane, locales, effects, row: slots.get('conversation.chat.commandview'),
    settings: slots.get('settings.section') };
}

describe('context policy client contract', () => {
  it('registers an independent settings section and saves or clears a complete exact route in one mutation', async () => {
    const writes = [];
    const form = { mutate: async ops => (writes.push(JSON.stringify(ops)), true) };
    const catalogResult = { ok: true, value: { groups: [] } };
    const { settings, menu } = mount(undefined, {
      getForm: id => { assert.equal(id, 'context-layers-policy'); return form; },
      catalog: async () => catalogResult,
    });
    assert.equal(settings.spec.id, manifest.name);
    assert.notEqual(settings.spec.id, menu.spec.id);
    assert.equal(settings.spec.label(), '分层上下文');
    const page = settings.spec.inject();
    assert.equal(page.form, form);
    assert.equal(await page.loadCatalog(), catalogResult);
    assert.equal(await page.writeRoute({ provider: 'vendor', model: 'auto/model' }), true);
    assert.equal(await page.writeRoute({ useSessionModel: true }), true);
    assert.equal(await page.writeRoute(undefined), true);
    assert.deepEqual(writes.map(write => JSON.parse(write)), [[false, 'vendor', 'auto/model'], [true, '', ''], [false, '', '']].map(([follow, provider, model]) => [
      { op: 'set', path: ['useSessionModel'], value: follow },
      { op: 'set', path: ['summarizationProvider'], value: provider },
      { op: 'set', path: ['summarizationModel'], value: model },
    ]));
  });

  it('opens the session policy inside the model menu without dismissing it', () => {
    const { menu, pane, locales, effects } = mount();
    assert.equal(manifest.exports['./client'], './client.js');
    assert.equal(manifest.dsh.client.platform, 'web');
    assert(manifest.files.includes('client.js'));
    assert.equal(menu.spec.id, 'dsh-context-layers-policy');
    assert.equal(pane.spec.key, menu.spec.id);
    let opened;
    const props = { sessionId: 'session', ...menu.spec.inject('session'), useAccess: () => true, locked: false,
      dismiss: () => assert.fail('must keep the menu open'), openPane: value => { opened = value; }, t: () => '上下文策略' };
    const row = menu.component(props).children[1];
    assert.equal(row.props.role, 'menuitem');
    assert.equal(row.props['data-model-menu-pane'], pane.spec.key);
    row.props.onClick();
    assert.equal(opened.key, pane.spec.key);
    assert.equal(opened.title, '上下文策略');
    assert.equal(pane.component({ ...props, locked: true }).props.ownerLocked, true);
    assert.equal(pane.component({ ...props, useAccess: () => false }), null);
    assert.equal(menu.component({ ...props, useAccess: () => false }), null);
    for (const [namespace] of locales.values()) {
      assert.equal(namespace, menu.spec.locale);
      assert.equal(namespace, pane.spec.locale);
    }
    const [, en] = locales.get('en');
    const [, zh] = locales.get('zh');
    assert.deepEqual(Object.keys(en), Object.keys(zh));
    assert.match(en.workspaceHelp, /does not share chat history/i);
    assert.equal(Object.hasOwn(en, 'budgetHint'), false);
    effects.forEach((dispose) => dispose());
    assert.equal(locales.size, 0);
  });

  it('shows only a per-session last read on the root row and invalidates it when workspace defaults change', async () => {
    const { menu, of } = mount(() => wrap());
    const last = (id) => menu.spec.inject(id).readLastPolicy();
    let changes = 0;
    const unsubscribe = menu.spec.inject('one').subscribePolicy(() => changes++);
    assert.equal(last('one'), undefined);
    await of('one')('status');
    assert.equal(last('one').complexity, 'standard');
    assert.equal(last('two'), undefined);
    await of('two')('default', policy);
    assert.equal(last('one'), undefined);
    assert.equal(last('two').complexity, 'standard');
    assert.equal(changes, 2);
    unsubscribe();
    await of('one')('status');
    assert.equal(changes, 2);
  });

  it('suppresses panel rows from start to settlement, preserving manual results and errors', () => {
    const { row, locales } = mount();
    assert.equal(row.spec.key, 'context-policy');
    const render = (args, outcome) => row.component({ node: { args, outcome }, t: key => locales.get('zh')[1][key] });
    const success = wrap().value.result;
    const error = { kind: 'error', text: 'refused' };
    for (const args of [' --panel status', '--panel set light temporary', ' --panel default-reset']) {
      for (const result of [null, success, error]) assert.equal(render(args, result), null);
    }
    assert.match(render(' status', success).children[0], /标准/);
    assert.doesNotMatch(render(null, success).children[0], /workspaceDefault/);
    assert.equal(render(' bad', error).children[0], 'refused');
  });

  it('uses the authenticated command Remote, with explicitly addressed mutations', async () => {
    const calls = [];
    const controller = new AbortController();
    const request = mount((...args) => { calls.push(args); return wrap(); }).of('receiving-session');
    const commands = [
      ['status', undefined, 'status'], ['set', policy, 'set standard session'],
      ['inherit', undefined, 'inherit'], ['default', { complexity: 'deep', memoryScope: 'workspace' }, 'default deep workspace'],
      ['default-reset', undefined, 'default-reset'],
    ];
    for (const [action, values, args] of commands) {
      const status = await request(action, values, controller.signal);
      const [sessionId, command, attachments, signal] = calls.at(-1);
      assert.equal(status.source, 'global');
      assert.equal(sessionId, 'receiving-session');
      assert.equal(command, `/context-policy --panel ${args}`);
      assert.equal(attachments.length, 0);
      assert.equal(signal, action === 'status' ? controller.signal : undefined);
    }
    for (const args of [['ignored'], ['set', { ...policy, memoryScope: 'session\n/unknown' }]]) {
      await assert.rejects(request(...args), { key: 'failed' });
    }
    assert.equal(calls.length, commands.length);
  });

  it('distinguishes denied, unknown, handler, and malformed results', async () => {
    for (const [response, expected] of [
      [{ ok: false, error: { message: 'denied' } }, { key: 'failed', detail: 'denied' }],
      [{ ok: true }, { key: 'commandUnavailable' }],
      [{ ok: true, value: { result: { kind: 'error', text: 'handler refusal' } } }, { key: 'failed', detail: 'handler refusal' }],
      [{ ok: true, value: { result: { kind: 'success', text: 'not JSON' } } }, { key: 'badResponse' }],
      [wrap({ ...policy, source: 'unknown' }), { key: 'badResponse' }],
      [wrap({ ...policy, workspaceDefault: { complexity: 'light' } }), { key: 'badResponse' }],
      [wrap({ ...policy, active: 'false' }), { key: 'badResponse' }],
    ]) {
      await assert.rejects(mount(() => response).of('session')('status'), expected);
    }
    const result = await mount(() => wrap({ ...policy, active: false, workspaceWritable: false })).of('session')('status');
    assert.equal(result.active, false);
    assert.equal(result.workspaceWritable, false);
  });

  it('blocks duplicate writes and stale reads during a write, including a new binding for the same session', async () => {
    const pending = Promise.withResolvers();
    let once = true;
    const { of } = mount(() => {
      if (!once) return wrap();
      once = false;
      return pending.promise;
    });
    const first = of('one')('set', policy);
    await assert.rejects(of('one')('inherit'), { key: 'busy' });
    await assert.rejects(of('one')('status'), { key: 'busy' });
    await of('two')('status');
    pending.resolve(wrap());
    await first;
    await of('one')('inherit');
  });

  it('lets a new binding proceed after the previous binding cancels a status read', async () => {
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const calls = [first, second];
    const { of } = mount(() => calls.shift().promise);
    const controller = new AbortController();
    const stale = of('session')('status', undefined, controller.signal);
    await assert.rejects(of('session')('set', policy), { key: 'busy' });
    controller.abort();
    const current = of('session')('status');
    first.resolve(wrap());
    await stale;
    await assert.rejects(of('session')('inherit'), { key: 'busy' });
    second.resolve(wrap());
    await current;
  });
});
