// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import SecurityScan from '../src/pages/SecurityScan';

it('prefills a shared scan URL after hydration and waits for consent and submission', async () => {
  const originalUrl = window.location.href;
  const fetchMock = vi.fn().mockRejectedValue(new Error('Network disabled'));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetchMock);
  const container = document.createElement('div');
  document.body.append(container);
  let root: Root | undefined;
  try {
    const page = createElement(StrictMode, null, createElement(SecurityScan));
    window.history.replaceState(null, '', '/security-scan/?url=example.com%2Fguide&keep=1');
    container.innerHTML = renderToString(page);
    const input = container.querySelector<HTMLInputElement>('#security-scan-url')!;
    expect(input.value).toBe('');

    await act(async () => {
      root = hydrateRoot(container, page);
    });
    expect(input.value).toBe('https://example.com/guide');
    expect(new URL(window.location.href).searchParams.get('url')).toBe(input.value);
    expect(new URL(window.location.href).searchParams.get('keep')).toBe('1');
    const consent = container.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    const submit = container.querySelector<HTMLButtonElement>('button[type=submit]')!;
    expect(consent.checked).toBe(false);
    await act(async () => submit.click());
    expect(container.querySelector('#security-consent-error')).not.toBeNull();
    await act(async () => consent.click());
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => submit.click());
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/security-scan', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ url: 'https://example.com/guide' }),
    }));
  } finally {
    await act(async () => root?.unmount());
    container.remove();
    window.history.replaceState(null, '', originalUrl);
    vi.unstubAllGlobals();
  }
});
