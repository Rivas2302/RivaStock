// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import AIChatWelcome from './AIChatWelcome';

describe('Sugerencias del chat', () => {
  it('prepara la consulta elegida sin enviarla', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const element = document.createElement('div');
    document.body.appendChild(element);
    const root = createRoot(element);
    const onSuggest = vi.fn();
    try {
      act(() => root.render(<AIChatWelcome canWrite onSuggest={onSuggest}/>));
      const button = Array.from(element.querySelectorAll('button')).find(item => item.textContent?.includes('Consultar stock'))!;
      act(() => button.click());
      expect(onSuggest).toHaveBeenCalledOnce();
      expect(onSuggest).toHaveBeenCalledWith(expect.stringContaining('stock'));
    } finally {
      act(() => root.unmount());
      element.remove();
      vi.unstubAllGlobals();
    }
  });
  it('oculta las acciones de escritura en modo lectura', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const element = document.createElement('div');
    const root = createRoot(element);
    try {
      act(() => root.render(<AIChatWelcome canWrite={false} onSuggest={vi.fn()}/>));
      expect(element.querySelectorAll('button')).toHaveLength(0);
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
