/**
 * 首次引导里唯一需要打字的一步：远端地址和管理令牌。
 *
 * 就在气泡里，提交前不离开这一步；令牌用 password 输入，提交后由上层立刻清空。
 * 空值在提交时标出来并把焦点送到该填的那一格，而不是让按钮悄悄没反应。
 */
import { useEffect, useId, useRef } from 'react';

import { PET_COPY } from './copy.js';
import type { FirstRunForm as FirstRunFormValue } from './use-first-run.js';

export function FirstRunForm({
  form,
  onGeometryChange,
}: {
  form: FirstRunFormValue;
  onGeometryChange?(): void;
}): React.JSX.Element {
  const addressId = useId();
  const tokenId = useId();
  const address = useRef<HTMLInputElement | null>(null);
  const token = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (document.hasFocus()) address.current?.focus();
  }, []);
  const blocked = form.busy || form.readLatestAddress !== null;
  const submit = (): void => {
    if (blocked) return;
    // 先把焦点送到要补的那一格，再让上层去校验，避免点了没反应。
    if (form.baseUrl.trim() === '') address.current?.focus();
    else if (form.token.trim() === '') token.current?.focus();
    form.submit();
    onGeometryChange?.();
  };
  return (
    <form
      className="pet-bubble__form"
      data-testid="pet-first-run-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label className="pet-bubble__field" htmlFor={addressId}>
        <span className="pet-bubble__field-label">{PET_COPY.firstRunAddress}</span>
        <input
          ref={address}
          id={addressId}
          className="pet-bubble__input"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder={PET_COPY.firstRunAddressPlaceholder}
          value={form.baseUrl}
          readOnly={blocked}
          aria-invalid={form.missingAddress}
          aria-describedby={form.missingAddress ? `${addressId}-error` : undefined}
          onChange={(event) => {
            form.setBaseUrl(event.target.value);
            onGeometryChange?.();
          }}
        />
        {form.missingAddress ? (
          <span className="pet-bubble__field-error" id={`${addressId}-error`} role="alert">
            {PET_COPY.firstRunAddressMissing}
          </span>
        ) : null}
      </label>
      <label className="pet-bubble__field" htmlFor={tokenId}>
        <span className="pet-bubble__field-label">{PET_COPY.firstRunToken}</span>
        <input
          ref={token}
          id={tokenId}
          className="pet-bubble__input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={form.token}
          readOnly={blocked}
          aria-invalid={form.missingToken}
          aria-describedby={form.missingToken ? `${tokenId}-error` : undefined}
          onChange={(event) => form.setToken(event.target.value)}
        />
        {form.missingToken ? (
          <span className="pet-bubble__field-error" id={`${tokenId}-error`} role="alert">
            {PET_COPY.firstRunTokenMissing}
          </span>
        ) : null}
      </label>
      {form.error !== null ? (
        <p className="pet-bubble__action-error" role="alert">
          {form.error}
        </p>
      ) : null}
      {form.readLatestAddress !== null ? (
        <button
          type="button"
          className="pet-bubble__submit"
          onClick={() => {
            form.readLatestAddress?.();
            address.current?.focus();
          }}
        >
          {PET_COPY.firstRunReadLatestAddress}
        </button>
      ) : null}
      <button type="submit" className="pet-bubble__submit" aria-busy={form.busy} disabled={blocked}>
        {PET_COPY.firstRunConnect}
      </button>
    </form>
  );
}
