import { describe, expect, it } from 'vitest';
import { createUserSchema, updateUserSchema } from '../../src/modules/users/user.validation';
import { handoverClaimSchema } from '../../src/modules/lost-found/claims/claim.validation';

const base = {
  email: 'test.user@mansnu.edu.eg',
  password: 'Password123',
  role: 'STUDENT' as const,
};

describe('English-only person names', () => {
  it('accepts an English name', () => {
    expect(createUserSchema.safeParse({ ...base, name: 'Ahmed El-Desouky' }).success).toBe(true);
    expect(handoverClaimSchema.safeParse({ receivedByName: 'Sara Mahmoud' }).success).toBe(true);
  });

  it('rejects an Arabic name with an Arabic message', () => {
    const result = createUserSchema.safeParse({ ...base, name: 'أحمد الدسوقي' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toContain('بالإنجليزي بس');
    }
    expect(handoverClaimSchema.safeParse({ receivedByName: 'سارة محمود' }).success).toBe(false);
    expect(updateUserSchema.safeParse({ name: 'مصطفى كمال' }).success).toBe(false);
  });

  it('rejects a non-empty Arabic name field but allows clearing it', () => {
    expect(
      createUserSchema.safeParse({ ...base, name: 'Ahmed El-Desouky', nameAr: 'أحمد' }).success,
    ).toBe(false);
    expect(updateUserSchema.safeParse({ nameAr: '' }).success).toBe(true);
    expect(updateUserSchema.safeParse({ nameAr: null }).success).toBe(true);
  });
});
