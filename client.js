window.__ModuleLoader__.load({
  id: 'dsh-context-layers',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const optionsSlot = 'conversation.input.model.options';
    const paneSlot = 'conversation.input.model.pane';
    const commandSlot = 'conversation.chat.commandview';
    const settingsSlot = 'settings.section';
    const settingsId = 'dsh-context-layers';
    const configId = 'context-layers-policy';
    const paneKey = 'dsh-context-layers-policy';
    const namespace = 'dsh-context-layers.policy';
    const complexities = ['light', 'standard', 'deep'];
    const scopes = ['temporary', 'session', 'workspace'];
    const visibleScopes = ['temporary', 'session'];
    const budgets = { light: '16K', standard: '64K', deep: '128K' };
    const defaultPair = { complexity: 'standard', memoryScope: 'session' };

    const en = {
      title: 'Context policy', complexity: 'Context mode', scope: 'Recovery scope', inactive: 'Layered context inactive',
      light: 'Light', standard: 'Standard', deep: 'Deep',
      lightHint: 'Organizes history sooner for quick tasks.',
      standardHint: 'Balances history and context use for daily work.',
      deepHint: 'Keeps more history for complex tasks.',
      temporary: 'Temporary', session: 'This session', workspace: 'Workspace (reserved)',
      'source-session': 'Session override', 'source-workspace': 'Workspace default', 'source-global': 'Global default',
      sessionSettings: 'Session policy', fromWorkspace: 'Inherited from workspace', fromGlobal: 'Using global defaults',
      temporaryHint: 'No new recovery notes. Chat history is still kept.',
      sessionHint: 'Restores work details within this session only.',
      activeNotice: 'Layered context is inactive. Changes are saved but not applied.',
      loading: 'Loading context policy…', working: 'Saving…', retry: 'Reload policy',
      saved: 'Saved',
      workspaceSettings: 'Workspace default', workspaceUnset: 'Not set', backToPolicy: 'Back to context policy',
      workspaceHelp: 'Applies to sessions without an override. Does not share chat history.',
      workspaceFirstPick: 'The first change starts from the global defaults and saves both fields.',
      workspaceReadOnly: 'You cannot edit this workspace default.',
      resetDefault: 'Clear workspace default',
      commandUnavailable: 'Context policy is unavailable for this session.',
      failed: 'Could not read or update context policy. Reload to check the current state.',
      badResponse: 'The context policy response was invalid. Reload to check the current state.',
      busy: 'Another update is still saving. Try reloading shortly.',
      settingsTitle: 'Layered context', globalSettings: 'Global defaults', globalHelp: 'Session and workspace overrides still take precedence.',
      compressionModel: 'Compaction model', compressionHelp: 'Used for manual and automatic compaction. Does not change the chat model.',
      compressionSettings: 'Context compaction',
      defaultRoute: 'Use the default compaction routing', routeUnavailable: 'Not in the current model catalog',
      sessionModelRoute: 'Current session model', sessionModelHelp: 'Follows the session’s latest model selection, even before its next reply.',
      routeUnverified: 'Saved route not yet verified', globalSessionScope: 'Per-session recovery',
      catalogLoading: 'Loading models…', catalogError: 'Could not load the full model catalog.', retryModels: 'Reload models',
      catalogEmpty: 'No models are available in the catalog.', autoSave: 'Changes are saved automatically.',
      settingsUnavailable: 'Settings are unavailable.', settingsReadOnly: 'These settings are read-only.',
      settingsFailed: 'Could not confirm the save. You can try again.', retrySave: 'Retry save',
    };
    const zh = {
      title: '上下文策略', complexity: '上下文模式', scope: '恢复范围', inactive: '分层上下文未启用',
      light: '轻量', standard: '标准', deep: '深度',
      lightHint: '更早整理旧内容，适合问答和小修改。',
      standardHint: '平衡历史保留和上下文开销，适合日常使用。',
      deepHint: '多保留一些历史，适合复杂任务。',
      temporary: '临时', session: '当前会话', workspace: '工作区（预留）',
      'source-session': '会话覆盖', 'source-workspace': '工作区默认', 'source-global': '全局默认',
      sessionSettings: '会话策略', fromWorkspace: '继承自工作区', fromGlobal: '使用全局默认',
      temporaryHint: '不新增恢复记录；聊天历史仍会保留。',
      sessionHint: '只在本会话内恢复工作现场。',
      activeNotice: '分层上下文未启用，设置会保存但暂不生效。',
      loading: '正在读取上下文策略…', working: '正在保存…', retry: '重新读取策略',
      saved: '已保存',
      workspaceSettings: '工作区默认策略', workspaceUnset: '未设置', backToPolicy: '返回上下文策略',
      workspaceHelp: '供未单独设置策略的会话使用，不共享聊天历史。',
      workspaceFirstPick: '首次以全局默认策略为初始值，选择后会同时保存两项。',
      workspaceReadOnly: '你无权修改此工作区默认策略。',
      resetDefault: '清除工作区默认策略',
      commandUnavailable: '当前会话无法使用上下文策略。',
      failed: '无法读取或更新上下文策略。请重新读取以确认当前状态。',
      badResponse: '上下文策略返回了无效的数据。请重新读取以确认当前状态。',
      busy: '还有一项策略更新正在保存，请稍后重试。',
      settingsTitle: '分层上下文', globalSettings: '全局默认策略', globalHelp: '会话覆盖和工作区默认策略仍然优先。',
      compressionModel: '压缩模型', compressionHelp: '手动和自动压缩共用此模型，不影响聊天模型。',
      compressionSettings: '上下文压缩',
      defaultRoute: '使用默认压缩路由', routeUnavailable: '不在当前模型目录中',
      sessionModelRoute: '当前会话模型', sessionModelHelp: '跟随该会话最新选择的聊天模型，无需等它回复一次。',
      routeUnverified: '暂时无法验证已保存的模型', globalSessionScope: '按会话恢复',
      catalogLoading: '正在读取模型…', catalogError: '未能完整读取模型目录。', retryModels: '重新读取模型',
      catalogEmpty: '模型目录中暂无可选模型。', autoSave: '更改后自动保存。',
      settingsUnavailable: '无法读取设置。', settingsReadOnly: '当前设置为只读。',
      settingsFailed: '未能确认保存结果，可以重试。', retrySave: '重试保存',
    };

    // Keep selectors and writes separate from composer input (including its draft and send action).
    const pair = (value) => !!value && complexities.includes(value.complexity) && scopes.includes(value.memoryScope);
    const same = (a, b) => !!a && !!b && a.complexity === b.complexity && a.memoryScope === b.memoryScope;
    const selection = ({ complexity, memoryScope }) => ({ complexity, memoryScope: memoryScope === 'workspace' ? 'session' : memoryScope });
    const fault = (key, detail) => ({ key, detail });

    function convert(response) {
      if (!response?.ok) throw fault('failed', response?.error?.message);
      const result = response.value?.result;
      if (!result) throw fault('commandUnavailable');
      if (result.kind === 'error') throw fault('failed', result.text);
      let status;
      try {
        if (result.kind !== 'success' || typeof result.text !== 'string') throw fault('badResponse');
        status = JSON.parse(result.text);
      } catch {
        throw fault('badResponse');
      }
      if (!pair(status) || !['session', 'workspace', 'global'].includes(status.source)
        || typeof status.workspaceAvailable !== 'boolean'
        || (status.workspaceDefault !== null && !pair(status.workspaceDefault))
        || (status.globalDefault !== undefined && !pair(status.globalDefault))
        || (status.active !== undefined && typeof status.active !== 'boolean')
        || (status.workspaceWritable !== undefined && typeof status.workspaceWritable !== 'boolean')) {
        throw fault('badResponse');
      }
      return status;
    }

    const muted = { color: 'var(--dsw-alias-label-secondary)' };
    const styles = `
      .dsh-context-policy-row{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:100%;min-height:34px;padding:5px 7px;border:0;border-radius:var(--dsw-radius-md,6px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;text-align:start;cursor:pointer}
      .dsh-context-policy-row:focus-visible{outline:2px solid var(--dsw-alias-label-secondary);outline-offset:-2px;background:var(--dsw-alias-interactive-bg-hover)}
      @media (hover:hover){.dsh-context-policy-row:hover:not(:disabled):not([aria-disabled=true]){background:var(--dsw-alias-interactive-bg-hover)}}
      .dsh-context-policy-row:disabled,.dsh-context-policy-row[aria-disabled=true]{color:var(--dsw-alias-label-dimmed);cursor:default}
      .dsh-context-policy-copy{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
      .dsh-context-policy-note{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.4;overflow-wrap:anywhere}
      .dsh-context-policy-meta{flex:none;color:var(--dsw-alias-label-secondary);font-size:12px;white-space:nowrap}
      .dsh-context-policy-mark{flex:none;width:16px;display:grid;place-items:center}
      .dsh-context-policy-row[data-model-menu-pane]{height:34px;padding:0 8px;line-height:20px}
      .dsh-context-policy-row[data-model-menu-pane] .dsh-context-policy-copy{flex:none;white-space:nowrap}
      .dsh-context-policy-row[data-model-menu-pane] .dsh-context-policy-meta{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;text-align:end;color:var(--dsw-alias-label-tertiary)}
      .dsh-context-policy-row[data-model-menu-pane] .dsh-context-policy-mark{width:12px;margin-inline-start:auto;color:var(--dsw-alias-label-tertiary)}
      .dsh-context-policy-row[data-model-menu-pane] .dsh-context-policy-mark svg{width:12px;height:12px}
      .dsh-context-policy-label{padding:3px 6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
      .dsh-context-policy-status{display:flex;justify-content:space-between;align-items:baseline;gap:4px;flex-wrap:wrap}
      .dsh-context-policy-alert{color:var(--dsw-alias-state-error-primary)}
      .dsh-context-policy-group+.dsh-context-policy-group{margin-top:5px}
      .dsh-context-policy-options{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:3px;padding:0 3px}
      .dsh-context-policy-choice{box-sizing:border-box;min-width:0;min-height:34px;padding:5px 1px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,6px);background:transparent;color:inherit;font:inherit;font-size:12px;line-height:17px;cursor:pointer;overflow-wrap:anywhere}
      .dsh-context-policy-choice[aria-checked=true]{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-label-secondary);font-weight:500}
      .dsh-context-policy-choice:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:-2px}
      .dsh-context-policy-choice[aria-disabled=true]{cursor:default;color:var(--dsw-alias-label-dimmed)}
      .dsh-context-policy-choice .dsh-context-policy-meta{display:block;font-size:11px;line-height:14px}
      .dsh-context-policy-choice svg{width:12px;height:12px;vertical-align:-2px;margin-inline-end:2px}
      @media (hover:hover){.dsh-context-policy-choice:hover:not([aria-disabled=true]){background:var(--dsw-alias-interactive-bg-hover)}}
      .dsh-context-policy-footer{margin-top:6px;border-top:1px solid var(--dsw-alias-border-l1)}
    `;

    function icon(path) {
      return h('svg', { 'aria-hidden': true, viewBox: '0 0 16 16', width: 16, height: 16, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: path }));
    }

    function MenuRow({ title, detail, meta, arrow, unavailable = false, onClick, buttonRef, ...props }) {
      const mark = arrow === 'back' ? 'M10 4L6 8l4 4' : arrow ? 'M6 4l4 4-4 4' : null;
      return h('button', { type: 'button', ref: buttonRef, role: 'menuitem',
        'aria-disabled': unavailable || undefined, className: 'dsh-context-policy-row',
        onClick: unavailable ? undefined : onClick, ...props },
      h('span', { className: 'dsh-context-policy-copy' }, title, detail && h('span', { className: 'dsh-context-policy-note' }, detail)),
      meta && h('span', { className: 'dsh-context-policy-meta' }, meta),
      mark && h('span', { className: 'dsh-context-policy-mark' }, icon(mark)));
    }

    const caption = (text, props = {}) => h('div', { className: 'dsh-context-policy-label', ...props }, text);
    const group = (label, children) => h('div', { className: 'dsh-context-policy-group', role: 'group', 'aria-label': label },
      caption(label, { 'aria-hidden': true }), h('div', { className: 'dsh-context-policy-options' }, children));
    const footer = (child) => h('div', { className: 'dsh-context-policy-footer' }, child);

    function PolicyPanel({ request, t, reportFailure, ownerLocked }) {
      const [status, setStatus] = React.useState(null);
      const [workspace, setWorkspace] = React.useState(false);
      const [pending, setPending] = React.useState(null);
      const [failure, setFailure] = React.useState(null);
      const [saved, setSaved] = React.useState(false);
      const requestRef = React.useRef(null);
      const startRef = React.useRef(null);
      const retryRef = React.useRef(null);
      const panelRef = React.useRef(null);
      const workspaceEntryRef = React.useRef(null);
      const returnToWorkspaceEntry = React.useRef(false);
      const reloading = React.useRef(false);

      React.useEffect(() => () => {
        const current = requestRef.current;
        requestRef.current = null;
        // Let an explicitly requested write finish, even when navigating away.
        if (current?.action === 'status') current.controller.abort();
      }, []);

      async function perform(action, draft) {
        if (requestRef.current) return;
        const current = { action, controller: new AbortController() };
        requestRef.current = current;
        if (action === 'status' && failure) {
          reloading.current = true;
          panelRef.current?.focus();
        }
        setPending(action);
        setFailure(null);
        setSaved(false);
        try {
          const next = await request(action, draft, current.controller.signal);
          if (requestRef.current !== current) return;
          setStatus(next);
          if (!next.workspaceAvailable) setWorkspace(false);
          setSaved(action !== 'status');
        } catch (error) {
          if (requestRef.current !== current) {
            if (action !== 'status') reportFailure(t(error?.key ?? 'failed'));
            return;
          }
          setFailure(error?.key ? error : fault('failed'));
        } finally {
          if (requestRef.current === current) {
            requestRef.current = null;
            setPending(null);
          }
        }
      }

      React.useEffect(() => { void perform('status'); }, []);
      const loaded = status !== null;
      React.useLayoutEffect(() => { panelRef.current?.focus(); }, []);
      React.useLayoutEffect(() => {
        const panel = panelRef.current;
        // Don't steal focus if the user has already moved out of the pane.
        if (panel?.contains(panel.ownerDocument.activeElement)) {
          if (failure) retryRef.current?.focus();
          else if (!pending && reloading.current) (startRef.current ?? panel).focus();
        }
        if (!pending) reloading.current = false;
      }, [failure, pending]);
      React.useLayoutEffect(() => {
        if (!loaded) return;
        const target = returnToWorkspaceEntry.current ? workspaceEntryRef.current ?? startRef.current : startRef.current;
        returnToWorkspaceEntry.current = false;
        target?.focus();
      }, [loaded, workspace]);
      const locked = ownerLocked || !!pending || !!failure;
      const value = workspace ? status?.workspaceDefault : status;
      const options = selection(value ?? status?.globalDefault ?? defaultPair);
      const readOnly = workspace && status?.workspaceWritable === false;
      function pick(field, chosen) {
        const next = { ...options, [field]: chosen };
        if (!same(value, next)) void perform(workspace ? 'default' : 'set', next);
      }
      const choices = (field, values) => values.map(chosen => {
        const checked = !!value && options[field] === chosen;
        const hint = t(`${chosen}Hint`);
        return h('button', {
          key: chosen, type: 'button', role: 'menuitemradio', className: 'dsh-context-policy-choice',
          ref: !workspace && field === 'complexity' && checked ? startRef : undefined,
          'aria-checked': checked, 'aria-disabled': locked || readOnly || undefined,
          title: hint, 'aria-description': hint, onClick: locked || readOnly ? undefined : () => pick(field, chosen),
        }, checked && icon('M3.5 8l3 3 6-6'), t(chosen),
        budgets[chosen] && h('span', { className: 'dsh-context-policy-meta' }, budgets[chosen]));
      });

      const progress = pending === 'status' ? t('loading') : pending ? t('working') : saved ? t('saved') : '';
      const saving = !!pending && pending !== 'status';
      function backToSession() {
        if (saving) return;
        returnToWorkspaceEntry.current = true;
        setSaved(false);
        setWorkspace(false);
      }
      function onKeyDown(event) {
        if (event.nativeEvent.isComposing) return;
        if (workspace && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          backToSession();
          return;
        }
        const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
        if (!horizontal && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const container = horizontal ? event.target.closest('.dsh-context-policy-options') : event.currentTarget;
        if (!container) return;
        event.preventDefault();
        event.stopPropagation();
        const rows = [...container.querySelectorAll('button:not([aria-disabled="true"]):not(:disabled)')];
        if (!rows.length) return;
        const index = rows.indexOf(container.ownerDocument.activeElement);
        const delta = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1;
        rows[index === -1 ? (delta === 1 ? 0 : rows.length - 1) : (index + delta + rows.length) % rows.length].focus();
      }
      const source = status && t({ workspace: 'fromWorkspace', global: 'fromGlobal', session: 'source-session' }[status.source]);
      return h('section', { 'aria-label': t(workspace ? 'workspaceSettings' : 'sessionSettings'),
        tabIndex: -1, ref: panelRef, onKeyDown },
        h('style', null, styles),
        h('div', { className: 'dsh-context-policy-label dsh-context-policy-status', role: 'status' },
          status && h('span', null, workspace ? t('workspaceSettings') : source), progress && h('span', null, progress)),
        failure && h(React.Fragment, null,
          caption(`${t(failure.key)}${typeof failure.detail === 'string' && failure.detail ? ` ${failure.detail}` : ''}`,
            { role: 'alert', className: 'dsh-context-policy-label dsh-context-policy-note dsh-context-policy-alert' }),
          h(MenuRow, { title: t('retry'), buttonRef: retryRef, onClick: () => void perform('status') })),
        status && h('div', { key: workspace ? 'workspace' : 'session', role: 'menu', 'aria-label': t(workspace ? 'workspaceSettings' : 'sessionSettings') },
          workspace ? h(React.Fragment, null,
            h(MenuRow, { title: t('backToPolicy'), arrow: 'back', buttonRef: startRef, unavailable: saving, onClick: backToSession }),
            caption(t('workspaceHelp')), !value && caption(t(readOnly ? 'workspaceUnset' : 'workspaceFirstPick')),
            readOnly && caption(t('workspaceReadOnly')))
            : status.active === false && caption(t('activeNotice')),
          group(t('complexity'), choices('complexity', complexities)),
          group(t('scope'), choices('memoryScope', visibleScopes)),
          workspace ? footer(
            h(MenuRow, { title: t('resetDefault'), unavailable: locked || readOnly || !value, onClick: () => void perform('default-reset') }))
            : status.workspaceAvailable && footer(
              h(MenuRow, { title: t('workspaceSettings'), arrow: true, buttonRef: workspaceEntryRef, unavailable: saving || !!failure,
              detail: status.workspaceDefault ? `${t(status.workspaceDefault.complexity)} · ${t(selection(status.workspaceDefault).memoryScope)}` : t('workspaceUnset'),
              onClick: () => { setSaved(false); setWorkspace(true); } }))));
    }

    function PolicyCommandRow({ node, t }) {
      // Panel requests already report pending, success and errors in the pane.
      if (/^\s*--panel\s+/u.test(node.args ?? '')) return null;
      if (!node.outcome) return h('div', { style: muted }, t('loading'));
      if (node.outcome.kind === 'error') return h('div', { role: 'alert' }, node.outcome.text || t('failed'));
      try {
        const status = convert({ ok: true, value: { result: node.outcome } });
        return h('div', { style: muted }, `${t('title')}：${t(status.complexity)} · ${t(status.memoryScope)} · ${t(`source-${status.source}`)}`,
          status.active === false && ` · ${t('inactive')}`);
      } catch {
        return h('div', { role: 'alert' }, t('badResponse'));
      }
    }

    function PolicyMenuEntry({ sessionId, useAccess, locked, openPane, readLastPolicy, subscribePolicy, t }) {
      const allowed = useAccess('commands/execute');
      const last = React.useSyncExternalStore(subscribePolicy, readLastPolicy);
      if (!allowed || !sessionId) return null;
      return h(React.Fragment, null,
        h('style', null, styles),
        MenuRow({ title: t('title'), meta: last && t(last.active === false ? 'inactive' : last.complexity), arrow: true,
          'data-model-menu-pane': paneKey, disabled: locked,
          onClick: () => openPane({ key: paneKey, title: t('title') }),
        }));
    }

    function PolicyMenuPane({ sessionId, useAccess, request, locked, reportFailure, t }) {
      const allowed = useAccess('commands/execute');
      return allowed && sessionId ? h(PolicyPanel, { key: sessionId, request, t, ownerLocked: locked, reportFailure }) : null;
    }

    const routeKey = (provider, model) => JSON.stringify([provider, model]);
    const sessionRouteKey = 'session-model';
    const settingsCss = `
      .dcl-settings { display:flex; flex-direction:column; gap:28px; width:100%; min-width:0; padding:8px 0; color:var(--dsw-alias-label-primary); }
      .dcl-settings h2 { margin:0 0 -4px; font-size:18px; line-height:28px; font-weight:500; }
      .dcl-settings-group { display:flex; flex-direction:column; gap:10px; min-width:0; }
      .dcl-settings-group h3 { margin:0; font-size:13px; line-height:22px; font-weight:500; }
      .dcl-settings-card { min-width:0; padding:0 16px; border:.5px solid var(--dsw-alias-settings-card-stroke); border-radius:var(--dsw-radius-xl); background:var(--dsw-alias-settings-card-fill); }
      .dcl-settings-row { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px 16px; padding:16px 0; }
      .dcl-settings-row + .dcl-settings-row { border-top:.5px solid var(--dsw-alias-border-l2); }
      .dcl-settings-copy { display:flex; flex:1 1 180px; flex-direction:column; gap:4px; min-width:0; font-size:14px; line-height:22px; }
      .dcl-settings-description, .dcl-settings-notice { font-size:12px; line-height:18px; color:var(--dsw-alias-label-tertiary); }
      .dcl-settings-select { position:relative; flex:0 1 auto; min-width:0; max-width:min(100%, 320px); margin-inline-start:auto; }
      .dcl-settings-select select, .dcl-settings-notice button { border:.5px solid var(--dsw-alias-border-l2); border-radius:var(--dsw-radius-md); background:transparent; color:var(--dsw-alias-label-primary); font:inherit; font-size:13px; line-height:20px; }
      .dcl-settings-select select { appearance:none; box-sizing:border-box; height:36px; max-width:100%; padding:0 36px 0 14px; border:none; background:var(--dsw-alias-bg-module-platform); font-size:14px; line-height:22px; text-overflow:ellipsis; }
      .dcl-settings-select select:not(:disabled) { cursor:pointer; }
      .dcl-settings-select select:hover:not(:disabled), .dcl-settings-notice button:hover { background:var(--dsw-alias-interactive-bg-hover); }
      .dcl-settings-select svg { pointer-events:none; position:absolute; right:12px; top:50%; transform:translateY(-50%); color:var(--dsw-alias-label-secondary); }
      .dcl-settings-notice { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
      .dcl-settings-card > .dcl-settings-notice { padding:0 0 12px; }
      .dcl-settings-notice button { padding:3px 9px; cursor:pointer; }
    `;
    function modelChoices(catalog) {
      const choices = new Map();
      for (const group of catalog?.groups ?? []) {
        if (!catalog.routableProviders.includes(group.id)) continue;
        for (const model of group.models) {
          const key = routeKey(group.id, model.id);
          choices.set(key, { provider: group.id, model: model.id, label: `${group.name} · ${model.name} (${model.id})` });
        }
      }
      return choices;
    }
    function saveRoute(form, route) {
      return form.mutate([
        { op: 'set', path: ['useSessionModel'], value: route?.useSessionModel === true },
        { op: 'set', path: ['summarizationProvider'], value: route?.provider ?? '' },
        { op: 'set', path: ['summarizationModel'], value: route?.model ?? '' },
      ]);
    }

    function SettingsPage({ form, loadCatalog, writeRoute, t }) {
      const state = React.useSyncExternalStore(listener => form.subscribe(listener), () => form.getSnapshot());
      const [catalog, setCatalog] = React.useState(null);
      const [catalogStatus, setCatalogStatus] = React.useState('loading');
      const [attempt, setAttempt] = React.useState(0);
      const [saveStatus, setSaveStatus] = React.useState(null);
      const saving = React.useRef(false);
      const lastWrite = React.useRef(null);
      const uid = React.useId();
      React.useEffect(() => {
        let current = true;
        setCatalogStatus('loading');
        setCatalog(null);
        void Promise.resolve().then(loadCatalog).then(result => {
          if (!current) return;
          if (!result.ok) { setCatalogStatus('error'); return; }
          setCatalog(result.value);
          setCatalogStatus(result.value.failures.length ? 'error' : 'ready');
        }).catch(() => { if (current) setCatalogStatus('error'); });
        return () => { current = false; };
      }, [loadCatalog, attempt]);

      async function save(write) {
        if (!state.writable || state.status !== 'ready' || saving.current) return;
        saving.current = true;
        lastWrite.current = write;
        setSaveStatus('working');
        try { setSaveStatus(await write() ? 'saved' : 'settingsFailed'); }
        catch { setSaveStatus('settingsFailed'); }
        finally { saving.current = false; }
      }

      if (state.status !== 'ready') return h('p', { role: 'status', style: muted }, t(state.status === 'loading' ? 'loading' : 'settingsUnavailable'));
      const value = { ...defaultPair, ...state.value };
      const choices = modelChoices(catalog);
      const selected = value.useSessionModel ? sessionRouteKey : value.summarizationProvider && value.summarizationModel
        ? routeKey(value.summarizationProvider, value.summarizationModel) : '';
      const disabled = !state.writable || saveStatus === 'working';
      const field = (title, selected, change, options, description) => h('div', { className: 'dcl-settings-row' },
        h('div', { className: 'dcl-settings-copy' }, h('label', { htmlFor: `${uid}-${title}` }, t(title)),
          description && h('span', { id: `${uid}-${title}-hint`, className: 'dcl-settings-description' }, description)),
        h('span', { className: 'dcl-settings-select' },
          h('select', { id: `${uid}-${title}`, 'aria-describedby': description ? `${uid}-${title}-hint` : undefined,
            value: selected, disabled, onChange: event => change(event.target.value) }, options),
          h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true },
            h('path', { d: 'm4 6 4 4 4-4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }))));
      const option = (id, label, disabled) => h('option', { key: id, value: id, disabled }, label);
      const group = (title, ...rows) => h('section', { className: 'dcl-settings-group', 'aria-labelledby': `${uid}-${title}` },
        h('h3', { id: `${uid}-${title}` }, t(title)), h('div', { className: 'dcl-settings-card' }, ...rows));
      return h('div', { className: 'dcl-settings' },
        h('style', null, settingsCss),
        h('h2', null, t('settingsTitle')),
        group('globalSettings',
          field('complexity', value.complexity, next => void save(() => form.set('complexity', next)),
            complexities.map(id => option(id, `${t(id)} · ${budgets[id]}`)), t('globalHelp')),
          field('scope', value.memoryScope, next => void save(() => form.set('memoryScope', next)),
            visibleScopes.map(id => option(id, t(id === 'session' ? 'globalSessionScope' : id))), t(`${value.memoryScope}Hint`))),
        group('compressionSettings',
          field('compressionModel', selected, next => {
            if (next === sessionRouteKey) void save(() => writeRoute({ useSessionModel: true }));
            else if (next === '' || (catalogStatus !== 'loading' && choices.has(next))) void save(() => writeRoute(choices.get(next)));
          }, [option('', t('defaultRoute')), option(sessionRouteKey, t('sessionModelRoute')),
            selected && selected !== sessionRouteKey && !choices.has(selected) && option(selected,
              `${value.summarizationProvider} · ${value.summarizationModel} — ${t(catalogStatus === 'ready' ? 'routeUnavailable' : 'routeUnverified')}`, true),
            ...Array.from(choices, ([id, route]) => option(id, route.label, catalogStatus === 'loading'))],
          [t('compressionHelp'), selected === sessionRouteKey && t('sessionModelHelp')].filter(Boolean).join(' ')),
          catalogStatus === 'loading' && h('div', { className: 'dcl-settings-notice', role: 'status' }, t('catalogLoading')),
          catalogStatus === 'ready' && choices.size === 0 && h('div', { className: 'dcl-settings-notice', role: 'status' }, t('catalogEmpty')),
          catalogStatus === 'error' && h('div', { className: 'dcl-settings-notice' }, h('span', { role: 'status' }, t('catalogError')),
            h('button', { type: 'button', onClick: () => setAttempt(n => n + 1) }, t('retryModels')))),
        h('div', { className: 'dcl-settings-notice' },
          h('span', { role: saveStatus === 'settingsFailed' ? 'alert' : 'status' }, t(!state.writable ? 'settingsReadOnly' : saveStatus ?? 'autoSave')),
          saveStatus === 'settingsFailed' && state.writable && lastWrite.current &&
            h('button', { type: 'button', onClick: () => void save(lastWrite.current) }, t('retrySave'))));
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.commands'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(namespace, 'en', en), `${namespace}: en`);
        ctx.effect(() => ctx.locale.register(namespace, 'zh', zh), `${namespace}: zh`);
        ctx.inject(['configForms', 'remote.models'], child => {
          const form = child.configForms.get(configId);
          const loadCatalog = () => child.remote.models.catalog();
          const t = ctx.locale.bind(namespace);
          child.effect(() => child.configForms.whileServed([configId], () => child.slots.inject(settingsSlot, () => child.slots.register({
            name: settingsSlot, id: settingsId, order: 60, label: () => t('settingsTitle'), locale: namespace,
            inject: () => ({ form, loadCatalog, writeRoute: route => saveRoute(form, route) }),
          }, SettingsPage))));
        });
        const pendingCalls = new Map();
        // Read on opening the policy pane rather than issuing a command every
        // time the user opens the model menu. The root row shows that last read.
        const lastPolicies = new Map();
        const listeners = new Set();
        const subscribePolicy = (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        };
        ctx.slots.inject(commandSlot, () => ctx.slots.register({
          name: commandSlot, key: 'context-policy', locale: namespace,
        }, PolicyCommandRow));
        ctx.slots.inject(optionsSlot, () => ctx.slots.register({
          name: optionsSlot, id: paneKey, order: 30, locale: namespace,
          inject: (sessionId) => ({ readLastPolicy: () => lastPolicies.get(sessionId), subscribePolicy }),
        }, PolicyMenuEntry));
        ctx.slots.inject(paneSlot, () => ctx.slots.register({
          name: paneSlot, key: paneKey, locale: namespace,
          inject: (sessionId) => ({
            async request(action, values, signal) {
              const hasPair = action === 'set' || action === 'default';
              if (hasPair ? !pair(values) : !['status', 'inherit', 'default-reset'].includes(action)) {
                throw fault('failed');
              }
              const mutating = action !== 'status';
              const abortSignal = mutating ? undefined : signal;
              const pending = pendingCalls.get(sessionId);
              if (pending && !pending.signal?.aborted) throw fault('busy');
              const current = { signal: abortSignal };
              pendingCalls.set(sessionId, current);
              try {
                const args = hasPair ? `${action} ${values.complexity} ${values.memoryScope}` : action;
                const result = convert(await ctx.remote.commands.execute(sessionId, `/context-policy --panel ${args}`, [], abortSignal));
                if (!abortSignal?.aborted) {
                  if (action === 'default' || action === 'default-reset') lastPolicies.clear();
                  lastPolicies.delete(sessionId);
                  lastPolicies.set(sessionId, result);
                  if (lastPolicies.size > 50) lastPolicies.delete(lastPolicies.keys().next().value);
                  for (const listener of listeners) listener();
                }
                return result;
              } finally {
                if (pendingCalls.get(sessionId) === current) pendingCalls.delete(sessionId);
              }
            },
          }),
        }, PolicyMenuPane));
      },
    };
  },
});
