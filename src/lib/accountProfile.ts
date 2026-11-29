import { supabase } from './supabase';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeDisplayName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const normalized = value.trim().replace(/\s+/g, ' ');
  return EMAIL_PATTERN.test(normalized) ? '' : normalized;
}

export function validateDisplayName(value: string): string | null {
  const normalized = normalizeDisplayName(value);
  if (normalized.length < 2 || normalized.length > 80) return 'Escribí tu nombre (entre 2 y 80 caracteres).';
  return null;
}

/** Saves a display name; an optional password is reserved for recovery and first-login setup. */
export async function saveAccountProfile(displayName: string, setupPassword?: string): Promise<void> {
  const normalizedName = normalizeDisplayName(displayName);
  const validationError = validateDisplayName(normalizedName);
  if (validationError) throw new Error(validationError);

  const { data, error } = await supabase.auth.updateUser({
    ...(setupPassword ? { password: setupPassword } : {}),
    data: {
      display_name: normalizedName,
      full_name: normalizedName,
      ...(setupPassword ? { password_set: true, must_change_password: false } : {}),
    },
  });
  if (error) throw new Error('No se pudo guardar tu perfil. Intentá de nuevo.');
  const userId = data.user?.id;
  if (!userId) throw new Error('No se pudo verificar la cuenta. Volvé a iniciar sesión.');

  const { error: profileError } = await supabase.from('profiles')
    .update({ display_name: normalizedName })
    .eq('id', userId);
  if (profileError) throw new Error('Se guardó la cuenta, pero no pudimos actualizar el nombre visible. Intentá guardar el perfil de nuevo.');
}

export async function changeAccountPassword(currentPassword: string, newPassword: string): Promise<void> {
  if (!currentPassword) throw new Error('Ingresá tu contraseña actual.');
  if (newPassword.length < 8) throw new Error('La contraseña debe tener 8 caracteres o más.');
  if (!/\d/.test(newPassword)) throw new Error('La contraseña debe incluir al menos un número.');

  const { error } = await supabase.auth.updateUser({
    password: newPassword,
    current_password: currentPassword,
  });
  if (!error) return;
  if (error.code === 'current_password_mismatch') {
    throw new Error('La contraseña actual no es correcta.');
  }
  throw new Error(error.message || 'No se pudo cambiar la contraseña. Intentá de nuevo.');
}
