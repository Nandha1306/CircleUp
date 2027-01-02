import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0 }));
const calls = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock('react', async load => {
  const actual = await load<typeof import('react')>();
  return {
    ...actual,
    useContext: () => { state.cursor += 1; return null; },
    useState: <T,>(initial: T) => {
      const index = state.cursor++;
      if (!(index in state.slots)) state.slots[index] = initial;
      return [state.slots[index] as T, (next: T | ((value: T) => T)) => {
        state.slots[index] = typeof next === 'function' ? (next as (value: T) => T)(state.slots[index] as T) : next;
      }];
    },
    useRef: <T,>(initial: T) => {
      const index = state.cursor++;
      if (!(index in state.slots)) state.slots[index] = { current: initial };
      return state.slots[index];
    },
    useEffect: () => { state.cursor += 1; },
  };
});

vi.mock('../packages/browser/api', () => ({
  api: calls.api,
  feedback: () => 'Cannot reach the service.',
  HttpError: class HttpError extends Error { status = 500; },
}));

const { Regions } = await import('../apps/admin/features/regions/Regions');

type NodeProps = {
  children?: ReactNode;
  title?: string;
  value?: string;
  disabled?: boolean;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  onSubmit?: (event: { preventDefault(): void }) => void;
  onClose?: () => void;
  pattern?: string;
};

function find(node: ReactNode, predicate: (element: ReactElement<NodeProps>) => boolean): ReactElement<NodeProps> | undefined {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = find(item, predicate);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement<NodeProps>(node)) return undefined;
  if (predicate(node)) return node;
  return find(node.props.children, predicate);
}

function render() {
  state.cursor = 0;
  return Regions() as ReactElement<NodeProps>;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

afterEach(() => {
  state.slots = [];
  state.cursor = 0;
  calls.api.mockReset();
});

describe('region edit dialog', () => {
  it('keeps the add code field while typing and preserves a failed save draft', async () => {
    const pendingSave = deferred<unknown>();
    calls.api.mockImplementation((path: string, method?: string) => {
      if (path === '/admin/regions/UN' && method === 'PUT') return pendingSave.promise;
      if (path === '/admin/regions' && method === 'GET') return Promise.resolve({ items: [{ code: 'IN', name: 'India' }] });
      return Promise.resolve({});
    });

    let tree = render();
    find(tree, element => element.type === 'button' && element.props.children === 'Add region')!.props.onClick!();
    tree = render();
    let dialog = find(tree, element => typeof element.props.title === 'string');
    expect(dialog?.props.title).toBe('Add region');

    let code = find(dialog?.props.children, element => element.type === 'input' && element.props.pattern === '[A-Z]{2}')!;
    code.props.onChange!({ target: { value: 'U' } });
    tree = render();
    dialog = find(tree, element => typeof element.props.title === 'string');
    code = find(dialog?.props.children, element => element.type === 'input' && element.props.pattern === '[A-Z]{2}')!;
    expect(code.props.value).toBe('U');

    code.props.onChange!({ target: { value: 'UN' } });
    tree = render();
    dialog = find(tree, element => typeof element.props.title === 'string');
    const name = find(dialog?.props.children, element => element.type === 'input' && element.props.pattern === undefined)!;
    name.props.onChange!({ target: { value: 'United Nations' } });
    tree = render();
    dialog = find(tree, element => typeof element.props.title === 'string');
    const form = find(dialog?.props.children, element => element.type === 'form')!;

    form.props.onSubmit!({ preventDefault() {} });
    await settle();
    tree = render();
    dialog = find(tree, element => typeof element.props.title === 'string');
    expect(dialog).toBeDefined();
    dialog!.props.onClose!();
    expect(find(render(), element => typeof element.props.title === 'string')).toBeDefined();

    pendingSave.reject(new Error('temporary failure'));
    await settle();
    tree = render();
    dialog = find(tree, element => typeof element.props.title === 'string');
    expect(dialog?.props.title).toBe('Add region');
    expect(find(dialog?.props.children, element => element.type === 'input' && element.props.pattern === '[A-Z]{2}')?.props.value).toBe('UN');
    expect(find(dialog?.props.children, element => element.type === 'input' && element.props.pattern === undefined)?.props.value).toBe('United Nations');
  });
});
