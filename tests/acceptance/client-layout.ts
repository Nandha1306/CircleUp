import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page, ViewportSize } from 'playwright-core';

const allowedWidths = new Set([320, 390, 1280]);

/** Keep existing acceptance dimensions unless CU-127 requests one supported width. */
export function clientViewport(defaultWidth: number, defaultHeight: number): ViewportSize {
  const value = process.env.CU127_VIEWPORT_WIDTH;
  if (value === undefined) return { width: defaultWidth, height: defaultHeight };

  if (!['320', '390', '1280'].includes(value) || !allowedWidths.has(Number(value))) {
    throw new Error('CU127_VIEWPORT_WIDTH must be exactly 320, 390, or 1280');
  }

  return { width: Number(value), height: defaultHeight };
}

type OverflowReport = {
  viewportWidth: number;
  scrollWidth: number;
  scrollX: number;
  scrollY: number;
  offenders: { tag: string; classes: string; left: number; right: number; width: number; scrollWidth: number; clientWidth: number }[];
  unnamedControls: { tag: string; classes: string; left: number; top: number; width: number; height: number }[];
  keyboardStartFound: boolean;
};

type FocusReport = {
  visible: boolean;
  visibleFocusIndicator: boolean;
  movedFromStart: boolean;
  tag: string;
  classes: string;
  left: number;
  top: number;
  width: number;
  height: number;
};

/** Capture a privacy-safe full-page image and reject visible horizontal overflow in CU-127 runs. */
export async function captureClientLayout(page: Page, task: string, label: string): Promise<void> {
  if (process.env.CU127_VIEWPORT_WIDTH === undefined) return;

  const viewport = clientViewport(1280, 900);
  const report = await page.evaluate((): OverflowReport => {
    const root = document.documentElement;
    const viewportWidth = root.clientWidth;
    const scrollWidth = Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0);
    const offenders = [...document.querySelectorAll<HTMLElement>('*')]
      .map(element => {
        const rect = element.getBoundingClientRect();
        return {
          tag: element.tagName.toLowerCase(),
          classes: typeof element.className === 'string' ? element.className.slice(0, 160) : '',
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        };
      })
      .filter(element => element.right > viewportWidth + 1 || element.left < -1 ||
        (element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0))
      .slice(0, 12);

    const controls = [...document.querySelectorAll<HTMLElement>(
      'button:enabled, input:enabled:not([type="hidden"]), select:enabled, textarea:enabled',
    )].filter(element => {
      if (element.hidden || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' &&
        Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0 && element.tabIndex >= 0;
    });
    const unnamedControls = controls.flatMap(element => {
      const labelledBy = element.getAttribute('aria-labelledby')?.split(/\s+/)
        .map(id => document.getElementById(id)?.textContent?.trim() ?? '').join('');
      const labelled = element.getAttribute('aria-label')?.trim() || labelledBy ||
        [...(element as HTMLButtonElement).labels ?? []].some(label => label.textContent?.trim());
      const buttonText = element.tagName === 'BUTTON' ? element.textContent?.trim() : '';
      if (labelled || buttonText) return [];
      const rect = element.getBoundingClientRect();
      return [{
        tag: element.tagName.toLowerCase(),
        classes: typeof element.className === 'string' ? element.className.slice(0, 160) : '',
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      }];
    }).slice(0, 12);

    const featureSelectors = 'main,[role="main"],[role="region"],article,section';
    const featureControls = controls.filter(element => element.closest('header,nav') === null &&
      element.closest(featureSelectors) !== null);
    const keyboardCandidates = featureControls.length >= 2
      ? featureControls : controls.filter(element => element.closest('header,nav') === null);
    const keyboardStart = keyboardCandidates[0];
    if (keyboardStart) keyboardStart.setAttribute('data-cu127-keyboard-start', '');

    return {
      viewportWidth,
      scrollWidth,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      offenders,
      unnamedControls,
      keyboardStartFound: Boolean(keyboardStart),
    };
  });

  const runId = process.env.CU127_RUN_ID;
  if (runId !== undefined && !/^[0-9TZ-]{1,40}$/.test(runId)) {
    throw new Error('CU127_RUN_ID must be a timestamp without path separators.');
  }
  const directory = join('.tmp', 'cu127', 'evidence', ...(runId ? [runId] : []));
  mkdirSync(directory, { recursive: true });
  const safeTask = task.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
  const safeLabel = label.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
  await page.screenshot({
    path: join(directory, `${safeTask}-${viewport.width}-${safeLabel}.png`),
    fullPage: true,
  });

  const errors: string[] = [];
  if (report.scrollWidth > report.viewportWidth + 1) {
    const details = report.offenders.map(element =>
      `<${element.tag}${element.classes ? `.${element.classes.trim().replace(/\s+/g, '.')}` : ''}>` +
      ` rect=${element.left}..${element.right} width=${element.width}` +
      ` scroll=${element.scrollWidth}/${element.clientWidth}`,
    );
    errors.push(
      `genericError: horizontal overflow ${report.scrollWidth}px in ${report.viewportWidth}px viewport; ` +
      (details.join('; ') || 'no single offending element found'),
    );
  }

  for (const element of report.unnamedControls) {
    errors.push(`genericError: visible enabled <${element.tag}${element.classes ? `.${element.classes.trim().replace(/\s+/g, '.')}` : ''}> has no accessible name; rect=${element.left},${element.top} ${element.width}x${element.height}`);
  }

  if (!report.keyboardStartFound) {
    errors.push('genericError: no visible enabled feature control was available for a Tab focus smoke check');
  } else {
    await page.evaluate(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body && active !== document.documentElement) {
        active.setAttribute('data-cu127-previous-focus', '');
      }
    });
    let focus: FocusReport | undefined;
    try {
      await page.locator('[data-cu127-keyboard-start]').evaluate(element => {
        (element as HTMLElement).focus({ preventScroll: true });
      });
      await page.keyboard.press('Tab');
      focus = await page.evaluate((): FocusReport => {
        const element = document.activeElement;
        if (!(element instanceof HTMLElement)) {
          return {
            visible: false,
            visibleFocusIndicator: false,
            movedFromStart: false,
            tag: 'none',
            classes: '',
            left: 0,
            top: 0,
            width: 0,
            height: 0,
          };
        }
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const visible = style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
        const outlineVisible = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
        const shadowVisible = style.boxShadow !== 'none';
        return {
          visible,
          visibleFocusIndicator: outlineVisible || shadowVisible,
          movedFromStart: !element.hasAttribute('data-cu127-keyboard-start'),
          tag: element.tagName.toLowerCase(),
          classes: typeof element.className === 'string' ? element.className.slice(0, 160) : '',
          left: Math.round(rect.left),
          top: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
      });
    } finally {
      await page.evaluate(({ scrollX, scrollY }) => {
        const prior = document.querySelector<HTMLElement>('[data-cu127-previous-focus]');
        prior?.focus({ preventScroll: true });
        document.querySelectorAll('[data-cu127-keyboard-start], [data-cu127-previous-focus]')
          .forEach(element => {
            element.removeAttribute('data-cu127-keyboard-start');
            element.removeAttribute('data-cu127-previous-focus');
          });
        window.scrollTo(scrollX, scrollY);
      }, { scrollX: report.scrollX, scrollY: report.scrollY });
    }

    if (!focus?.visible || !focus.visibleFocusIndicator || !focus.movedFromStart) {
      const target = focus
        ? `<${focus.tag}${focus.classes ? `.${focus.classes.trim().replace(/\s+/g, '.')}` : ''}> rect=${focus.left},${focus.top} ${focus.width}x${focus.height}`
        : 'no focus target';
      errors.push(`genericError: Tab did not move focus to another control with a visible outline or shadow; ${target}`);
    }
  }

  if (errors.length) throw new Error(errors.join('\n'));
}
