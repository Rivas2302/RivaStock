import { describe, expect, it } from 'vitest';
import { insertAtSelection } from './composer';

describe('inserción de emojis', () => {
  it('inserta en el cursor y conserva el resto del mensaje', () => {
    expect(insertAtSelection('Hola mundo', 5, 5, '😊')).toEqual({ value: 'Hola 😊mundo', caret: 7 });
  });
  it('reemplaza una selección y respeta emojis existentes', () => {
    expect(insertAtSelection('😊 hola', 3, 7, '👍')).toEqual({ value: '😊 👍', caret: 5 });
  });
  it('limita los índices al texto disponible', () => {
    expect(insertAtSelection('Hola', 99, 99, '✅')).toEqual({ value: 'Hola✅', caret: 5 });
  });
});
