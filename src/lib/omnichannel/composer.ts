export const quickEmojis = [
  '😀','😊','😂','🥰','😍','😉','😅','😎','🤔','🙌','👍','👋','❤️','🔥','✨','✅','🙏','🎉','💚','📦',
] as const;

// Textarea selection offsets and string lengths both use UTF-16 code units.
export function insertAtSelection(value: string, start: number, end: number, text: string) {
  const from = Math.max(0, Math.min(start, value.length));
  const to = Math.max(from, Math.min(end, value.length));
  return { value: value.slice(0, from) + text + value.slice(to), caret: from + text.length };
}
