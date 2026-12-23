import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { enumLabel } from '@/lib/labels';
import { ApiError, getErrorMessage } from '@/lib/api';

describe('Arabic-only labels', () => {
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
