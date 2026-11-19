import type { OwnerRef, PluginSettingsSection } from '@pet/contracts';
import { useEffect, useRef, useState, type JSX } from 'react';

import { pluginSectionKey } from '../../shared/use-plugin-settings.js';
import { ConfigForm } from '../config-form.js';
import { COPY } from '../copy.js';
import { Button, Card, Status } from '../minimal-ui/controls.js';
import { usePluginConfig, type ConfigBridge } from '../use-config.js';

export interface PluginConfigPanelProps {
  owner: OwnerRef;
  bridge?: ConfigBridge | null;
  title?: string | undefined;
  backLabel?: string | undefined;
  onBack?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

/** A host-defined schema form with the same save and conflict handling in both windows. */
export function PluginConfigPanel({
  owner,
  bridge = typeof window === 'undefined' ? null : (window.petConsole ?? null),
  title = '配置项',
  backLabel = COPY.backToPlugins,
  onBack,
  onDirtyChange,
}: PluginConfigPanelProps): JSX.Element {
  const state = usePluginConfig(owner, bridge);
  const summaryRef = useRef<HTMLDivElement>(null);
  const errorCount = Object.keys(state.errors).length;
  const { dirty } = state;

  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // Give validation errors focus so keyboard users can find the corresponding fields.
  useEffect(() => {
    if (errorCount > 0) summaryRef.current?.focus();
  }, [errorCount]);

  if (!state.available) {
    return (
      <Card title={COPY.missingBridge}>
        <p className="row__desc">请从桌宠的“设置”重新打开窗口。</p>
        {onBack ? <Button onClick={onBack}>{backLabel}</Button> : null}
      </Card>
    );
  }

  const inspected = state.inspection;
  const saved = inspected?.snapshot ?? null;
  const locked = state.saving || state.reloading || state.conflict;

  return (
    <>
      {onBack || inspected ? (
        <div className="card__foot">
          {onBack ? (
            <Button size="small" variant="ghost" onClick={onBack}>
              {backLabel}
            </Button>
          ) : null}
          {inspected ? (
            <span className="row__desc">
              {saved === null
                ? '还没有保存过配置，这次保存会新建一条记录。'
                : `已保存版本 ${saved.revision} · Schema ${saved.schemaVersion}`}
            </span>
          ) : null}
        </div>
      ) : null}

      <Card title={title}>
        {state.loading ? (
          <p className="row__desc" role="status">
            {COPY.loading}
          </p>
        ) : null}

        {state.error === null ? null : (
          <div className="card__foot" role="alert">
            <Status tone="danger">{'读取配置失败：' + state.error}</Status>
            <Button size="small" disabled={state.reading} onClick={state.retry}>
              {COPY.retry}
            </Button>
          </div>
        )}

        {state.conflict ? (
          <div className="card__foot" role="alert">
            <Status tone="danger">这份配置已被其他窗口改过。你的编辑仍保留在这里。</Status>
            <Button size="small" disabled={state.reading} onClick={state.reload}>
              放弃草稿并重新读取
            </Button>
          </div>
        ) : null}

        {errorCount === 0 ? null : (
          <div className="row__desc" role="alert" tabIndex={-1} ref={summaryRef}>
            <Status tone="danger">{`有 ${errorCount} 处需要修改，已标在对应字段下方。`}</Status>
          </div>
        )}

        {state.failure === null ? null : (
          <p className="row__desc" role="alert">
            <Status tone="danger">{'保存失败：' + state.failure}</Status>
          </p>
        )}

        {state.notice === null ? null : (
          <p className="config-banner" role="status">
            {state.notice}
          </p>
        )}

        {state.root === null || state.draft === null ? null : (
          <form
            className="config-form"
            data-testid="config-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void state.save();
            }}
          >
            <ConfigForm
              root={state.root}
              draft={state.draft}
              errors={state.errors}
              disabled={locked}
              onChange={state.update}
              onPresence={state.presence}
              onAddItem={state.addItem}
              onRemoveItem={state.removeItem}
            />

            <div className="config-actions">
              <Button
                type="submit"
                variant="primary"
                disabled={locked || state.reading || state.error !== null}
                data-testid="config-save"
              >
                {state.saving ? '保存中…' : '保存'}
              </Button>
              {state.conflict ? null : (
                <Button
                  disabled={!dirty || locked}
                  data-testid="config-reset"
                  onClick={state.reload}
                >
                  放弃改动
                </Button>
              )}
              <span className="config-count">{dirty ? '有未保存的改动' : '没有未保存的改动'}</span>
            </div>
          </form>
        )}
      </Card>
    </>
  );
}

/** Keep opened drafts while their contribution remains active, even when it is out of view. */
export function PluginConfigSections({
  sections,
  selected,
  bridge,
  showTitle = false,
}: {
  sections: readonly PluginSettingsSection[] | null;
  selected: string | null;
  bridge: ConfigBridge | null;
  showTitle?: boolean;
}): JSX.Element {
  const [opened, setOpened] = useState<readonly string[]>([]);
  useEffect(() => {
    setOpened((current) => {
      const next = current.filter((key) =>
        sections?.some((section) => pluginSectionKey(section) === key),
      );
      if (selected !== null && !next.includes(selected)) next.push(selected);
      return next.length === current.length && next.every((key, index) => key === current[index])
        ? current
        : next;
    });
  }, [sections, selected]);

  return (
    <>
      {sections?.map((section) => {
        const key = pluginSectionKey(section);
        if (section.view !== 'schema' || (key !== selected && !opened.includes(key))) return null;
        return (
          <div key={key} className="plugin-config-section" hidden={key !== selected}>
            <PluginConfigPanel
              owner={section.owner}
              bridge={bridge}
              title={showTitle ? section.title : undefined}
            />
          </div>
        );
      })}
    </>
  );
}
