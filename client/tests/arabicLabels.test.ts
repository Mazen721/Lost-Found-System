import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { enumLabel } from '@/lib/labels';
import { ApiError, getErrorMessage } from '@/lib/api';

describe('Arabic-only labels', () => {
  it('keeps CampusCare as brand identity with Arabic descriptor', () => {
    expect(i18n.t('meta.brand')).toBe('CampusCare');
    expect(i18n.t('meta.fullName')).toBe('CampusCare للمفقودات والمعثورات');
    expect(i18n.t('meta.title')).toContain('CampusCare للمفقودات والمعثورات');
  });

  it('localizes moderation and value activity actions', () => {
    expect(enumLabel('action', 'ITEM_PUBLICATION_APPROVED')).toBe('اعتماد نشر بلاغ');
    expect(enumLabel('action', 'ITEM_PUBLICATION_REJECTED')).toBe('رفض نشر بلاغ');
    expect(enumLabel('action', 'ITEM_VALUE_ADJUSTED')).toBe('تعديل القيمة التقديرية');
    expect(enumLabel('action', 'LOCATION_ACTIVATED')).toBe('تفعيل موقع');
    expect(enumLabel('action', 'POSTING_MODERATION_SETTING_UPDATED')).toBe(
      'تحديث إعداد اعتماد النشر',
    );
    expect(enumLabel('entityType', 'PostingSettings')).toBe('إعدادات اعتماد النشر');
    expect(enumLabel('status', 'PENDING_APPROVAL')).toBe('بانتظار الاعتماد');
  });

  it('localizes rate-limit and payload server errors', () => {
    for (const key of ['rateLimited', 'payloadTooLarge', 'unsupportedMediaType']) {
      const message = getErrorMessage(
        new ApiError('English fallback', 400, 'X', undefined, key),
      );
      expect(message).toMatch(/[\u0600-\u06FF]/);
      expect(message).not.toBe('English fallback');
    }
  });

  it('never surfaces a raw English internal error', () => {
    expect(getErrorMessage(new Error('Unable to decode image'))).toBe(
      i18n.t('errors.generic'),
    );
  });

  it('has an Arabic location-activated activity description', () => {
    expect(i18n.t('activity.locationActivated', { building: 'أ', floor: 'ب', room: 'ج' })).toContain(
      'تفعيل الموقع',
    );
  });
});

import { isEnglishName } from '@/lib/englishName';
import { tr } from '@/i18n/localize';

describe('English-only person names', () => {
  it('accepts English and rejects Arabic names', () => {
    expect(isEnglishName('Ahmed El-Desouky')).toBe(true);
    expect(isEnglishName('أحمد الدسوقي')).toBe(false);
    expect(isEnglishName('Ahmed أحمد')).toBe(false);
  });

  it('always displays the English name even if a legacy Arabic name exists', () => {
    expect(tr({ name: 'Ahmed El-Desouky', nameAr: 'أحمد الدسوقي' }, 'name')).toBe(
      'Ahmed El-Desouky',
    );
  });
});
