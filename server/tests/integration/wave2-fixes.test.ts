import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../src/config/constants';

let replSet: MongoMemoryReplSet;
let app: Express;
let seedDatabase: (options?: { silent?: boolean }) => Promise<unknown>;
let SEED_PASSWORD: string;
let DEMO_ACCOUNTS: (typeof import('../../src/config/constants'))['DEMO_ACCOUNTS'];
let Location: (typeof import('../../src/modules/locations/location.model'))['Location'];
let LostFoundItem: (typeof import('../../src/modules/lost-found/items/lostFoundItem.model'))['LostFoundItem'];
let ClaimRequest: (typeof import('../../src/modules/lost-found/claims/claimRequest.model'))['ClaimRequest'];
let User: (typeof import('../../src/modules/auth/user.model'))['User'];
let Notification: (typeof import('../../src/shared/models/Notification.model'))['Notification'];
let updateUserService: (typeof import('../../src/modules/users/user.service'))['updateUser'];
let updateUserStatusService: (typeof import('../../src/modules/users/user.service'))['updateUserStatus'];
let tempUploadRoot = '';

const tokens = new Map<Role, string>();
const userIds = new Map<Role, string>();

function bearer(role: Role): string {
  return `Bearer ${tokens.get(role) ?? ''}`;
}

function login(email: string, password: string) {
  return request(app).post('/api/v1/auth/login').send({ email, password });
}

function uniqueTitle(label: string): string {
  return `${label} ${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function pastDate(): string {
  return new Date(Date.now() - 2 * 86_400_000).toISOString();
}

async function activeLocationId(): Promise<string> {
  const location = await Location.findOne({ isActive: true }).select('_id').lean();
  if (!location) throw new Error('Seed is missing an active location');
  return location._id.toString();
}

interface CreateItemOverrides {
  reportType?: 'LOST' | 'FOUND';
  itemTitle?: string;
  description?: string;
  privateIdentificationDetails?: string;
  category?: string;
  color?: string;
  brand?: string;
  locationDetails?: string;
  occurrenceDate?: string;
}

async function createItem(
  role: Role,
  overrides: CreateItemOverrides = {},
): Promise<{ id: string; reportNumber: string }> {
  const locationId = await activeLocationId();
  const fields: Record<string, string> = {
    reportType: overrides.reportType ?? 'LOST',
    itemTitle: overrides.itemTitle ?? uniqueTitle('Wave2 test item'),
    description:
      overrides.description ??
      'A detailed description used by the Wave 2 regression test suite.',
    privateIdentificationDetails:
      overrides.privateIdentificationDetails ?? 'Hidden mark used for verification',
    category: overrides.category ?? 'Bags',
    color: overrides.color ?? 'Black',
    brand: overrides.brand ?? 'North Face',
    locationId,
    locationDetails: overrides.locationDetails ?? 'Bench outside the test lab',
    occurrenceDate: overrides.occurrenceDate ?? pastDate(),
  };

  let builder = request(app)
    .post('/api/v1/lost-found/items')
    .set('Authorization', bearer(role));
  for (const [key, value] of Object.entries(fields)) {
    builder = builder.field(key, value);
  }
  const response = await builder.expect(201);
  return response.body.item as { id: string; reportNumber: string };
}

function submitClaimRequest(
  role: Role,
  fields: Record<string, string>,
) {
  let builder = request(app)
    .post('/api/v1/lost-found/claims')
    .set('Authorization', bearer(role));
  for (const [key, value] of Object.entries(fields)) {
    builder = builder.field(key, value);
  }
  return builder;
}

async function submitClaim(role: Role, fields: Record<string, string>) {
  const response = await submitClaimRequest(role, fields).expect(201);
  return response.body.claim as {
    id: string;
    status: string;
    claimant: { id: string };
    supportingEvidence: Array<{ url: string; publicId?: string }>;
  };
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  tempUploadRoot = await mkdtemp(path.join(os.tmpdir(), 'campuscare-wave2-uploads-'));

  const testSecret = `wave2-test-only-${'0'.repeat(24)}`;
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = replSet.getUri('campuscare-wave2');
  process.env.JWT_SECRET = testSecret;
  process.env.JWT_EXPIRES_IN = '1d';
  process.env.CLIENT_URL = 'http://localhost:5173';
  process.env.DEMO_MODE = 'true';
  process.env.CLOUDINARY_CLOUD_NAME = '';
  process.env.CLOUDINARY_API_KEY = '';
  process.env.CLOUDINARY_API_SECRET = '';
  process.env.GEMINI_API_KEY = '';
  process.env.GEMINI_MODEL = 'gemini-2.5-flash';
  process.env.STORAGE_DRIVER = 'local';
  process.env.UPLOAD_DIR = tempUploadRoot;
  process.env.PUBLIC_API_URL = 'https://api.campuscare.test';

  await mongoose.connect(process.env.MONGODB_URI);

  const seedModule = await import('../../src/seed/seed');
  seedDatabase = seedModule.seedDatabase;
  ({ SEED_PASSWORD } = seedModule);
  ({ Location } = await import('../../src/modules/locations/location.model'));
  ({ LostFoundItem } = await import(
    '../../src/modules/lost-found/items/lostFoundItem.model'
  ));
  ({ ClaimRequest } = await import(
    '../../src/modules/lost-found/claims/claimRequest.model'
  ));
  ({ User } = await import('../../src/modules/auth/user.model'));
  ({ Notification } = await import('../../src/shared/models/Notification.model'));
  ({ updateUser: updateUserService, updateUserStatus: updateUserStatusService } =
    await import('../../src/modules/users/user.service'));
  ({ DEMO_ACCOUNTS } = await import('../../src/config/constants'));
  ({ app } = await import('../../src/app'));

  await seedDatabase({ silent: true });

  for (const role of ['SUPER_ADMIN', 'LOST_FOUND_MANAGER', 'STUDENT', 'EMPLOYEE'] as Role[]) {
    const response = await login(DEMO_ACCOUNTS[role].email, SEED_PASSWORD).expect(200);
    tokens.set(role, response.body.token as string);
    userIds.set(role, response.body.user.id as string);
  }
}, 240_000);

afterAll(async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
  if (tempUploadRoot) {
    await rm(tempUploadRoot, { recursive: true, force: true });
  }
});

describe('Wave 2 — app hardening', () => {
  it('reports connected database health on both health routes', async () => {
    for (const route of ['/health', '/api/v1/health']) {
      const response = await request(app).get(route).expect(200);
      expect(response.body).toEqual({ status: 'ok', db: 'connected' });
    }
  });

  it('sets private cache headers on reference metadata', async () => {
    const response = await request(app)
      .get('/api/v1/meta')
      .set('Authorization', bearer('STUDENT'))
      .expect(200);
    expect(response.headers['cache-control']).toBe('private, max-age=300');
  });
});

describe('Wave 2 — item lifecycle and claims', () => {
  it('rejects self-claiming a found item reported by the same user with 403', async () => {
    const found = await createItem('STUDENT', {
      reportType: 'FOUND',
      itemTitle: uniqueTitle('Self-claim found item'),
    });

    const response = await submitClaimRequest('STUDENT', {
      itemId: found.id,
      claimDescription: 'I would like to claim the item I reported as found myself.',
      identifyingDetailsProvided: 'Claiming my own found item.',
    }).expect(403);
    expect(response.body.error.messageKey).toBe('ownFoundReportClaimForbidden');
  });

  it('rejects a duplicate active claim with 409 and persists the active claim key', async () => {
    const found = await createItem('LOST_FOUND_MANAGER', {
      reportType: 'FOUND',
      itemTitle: uniqueTitle('Duplicate claim target'),
    });

    const first = await submitClaim('STUDENT', {
      itemId: found.id,
      claimDescription: 'This item belongs to me; I lost it last week on campus.',
      identifyingDetailsProvided: 'It has my initials written inside.',
    });

    const stored = await ClaimRequest.findById(first.id)
      .select('activeClaimKey')
      .lean();
    expect(stored?.activeClaimKey).toBe(`${found.id}:${userIds.get('STUDENT')}`);

    const duplicate = await submitClaimRequest('STUDENT', {
      itemId: found.id,
      claimDescription: 'Submitting a duplicate claim for the same found item.',
      identifyingDetailsProvided: 'Same identifying details again.',
    }).expect(409);
    expect(duplicate.body.error.messageKey).toBe('claimAlreadyActive');
  });

  it('rejects closing items with active or approved claims with 409', async () => {
    const found = await createItem('LOST_FOUND_MANAGER', {
      reportType: 'FOUND',
      itemTitle: uniqueTitle('Closing guard target'),
    });
    const claim = await submitClaim('STUDENT', {
      itemId: found.id,
      claimDescription: 'This item is mine and I can prove ownership with details.',
      identifyingDetailsProvided: 'There is a private engraving matching my report.',
    });

    const activeClose = await request(app)
      .patch(`/api/v1/lost-found/items/${found.id}`)
      .set('Authorization', bearer('LOST_FOUND_MANAGER'))
      .send({ status: 'CLOSED' })
      .expect(409);
    expect(activeClose.body.error.messageKey).toBe('cannotCloseItemWithActiveClaims');

    await request(app)
      .patch(`/api/v1/lost-found/claims/${claim.id}/review`)
      .set('Authorization', bearer('LOST_FOUND_MANAGER'))
      .send({ action: 'START_VERIFICATION', notes: 'Initial verification complete.' })
      .expect(200);
    await request(app)
      .patch(`/api/v1/lost-found/claims/${claim.id}/review`)
      .set('Authorization', bearer('LOST_FOUND_MANAGER'))
      .send({ action: 'APPROVE', notes: 'Ownership verified.' })
      .expect(200);

    const approvedClose = await request(app)
      .patch(`/api/v1/lost-found/items/${found.id}`)
      .set('Authorization', bearer('LOST_FOUND_MANAGER'))
      .send({ status: 'CLOSED' })
      .expect(409);
    expect(approvedClose.body.error.messageKey).toBe(
      'cannotCloseItemWithApprovedClaim',
    );
  });

  it('releases a matched LOST item from MATCH_CONFIRMED back to OPEN when its claim is rejected', async () => {
    const title = uniqueTitle('Matched laptop bag');
    const description =
      'Lost near the engineering lab with a blue keychain inside the front pocket.';
    const lost = await createItem('STUDENT', {
      reportType: 'LOST',
      itemTitle: title,
      description,
      category: 'Bags',
      color: 'Black',
      brand: 'North Face',
    });
    const found = await createItem('LOST_FOUND_MANAGER', {
      reportType: 'FOUND',
      itemTitle: title,
      description:
        'Found near the engineering lab with a blue keychain inside the front pocket.',
      category: 'Bags',
      color: 'Black',
      brand: 'North Face',
    });

    const suggestions = await request(app)
      .get('/api/v1/lost-found/matches')
      .query({ status: 'SUGGESTED', itemId: lost.id })
      .set('Authorization', bearer('LOST_FOUND_MANAGER'))
      .expect(200);
    const match = (
      suggestions.body.data as Array<{
        id: string;
        lostItem: { id: string } | null;
        foundItem: { id: string } | null;
      }>
    ).find(
      (entry) =>
        entry.lostItem?.id === lost.id && entry.foundItem?.id === found.id,
    );
    expect(match).toBeDefined();

    await request(app)
      .patch(`/api/v1/lost-found/matches/${match!.id}`)
      .set('Authorization', bearer('LOST_FOUND_MANAGER'))
      .send({ action: 'CONFIRM' })
      .expect(200);
    expect((await LostFoundItem.findById(lost.id))?.status).toBe('MATCH_CONFIRMED');
    expect((await LostFoundItem.findById(found.id))?.status).toBe('MATCH_CONFIRMED');

    const claim = await submitClaim('STUDENT', {
      itemId: found.id,
      linkedLostItemId: lost.id,
      claimDescription: 'I lost this bag near the engineering lab with a blue keychain.',
      identifyingDetailsProvided: 'My initials are under the flap and the keychain is blue.',
    });
    expect((await LostFoundItem.findById(found.id))?.status).toBe('CLAIM_UNDER_REVIEW');

    await request(app)
      .patch(`/api/v1/lost-found/claims/${claim.id}/review`)
      .set('Authorization', bearer('LOST_FOUND_MANAGER'))
      .send({
        action: 'REJECT',
        rejectionReason: 'The identifying details did not match the private report.',
      })
      .expect(200);

    expect((await LostFoundItem.findById(found.id))?.status).toBe('OPEN');
    expect((await LostFoundItem.findById(lost.id))?.status).toBe('OPEN');
    const rejectedClaim = await ClaimRequest.findById(claim.id)
      .select('activeClaimKey approvedItemKey')
      .lean();
    expect(rejectedClaim?.activeClaimKey).toBeUndefined();
    expect(rejectedClaim?.approvedItemKey).toBeUndefined();
  });

  it('blocks non-staff users from archived and closed items in lists and detail', async () => {
    const item = await createItem('STUDENT', {
      reportType: 'LOST',
      itemTitle: uniqueTitle('Archived guard item'),
    });
    await request(app)
      .patch(`/api/v1/lost-found/items/${item.id}`)
      .set('Authorization', bearer('STUDENT'))
      .send({ status: 'CLOSED' })
      .expect(200);

    const byStatus = await request(app)
      .get('/api/v1/lost-found/items')
      .query({ status: 'RETURNED' })
      .set('Authorization', bearer('EMPLOYEE'))
      .expect(403);
    expect(byStatus.body.error.messageKey).toBe('archivedItemsForbidden');

    const byArchivedScope = await request(app)
      .get('/api/v1/lost-found/items')
      .query({ scope: 'archived' })
      .set('Authorization', bearer('EMPLOYEE'))
      .expect(403);

    const allScope = await request(app)
      .get('/api/v1/lost-found/items')
      .query({ scope: 'all', limit: '100' })
      .set('Authorization', bearer('EMPLOYEE'))
      .expect(200);
    expect(
      (allScope.body.data as Array<{ id: string }>).some((entry) => entry.id === item.id),
    ).toBe(false);

    const direct = await request(app)
      .get(`/api/v1/lost-found/items/${item.id}`)
      .set('Authorization', bearer('EMPLOYEE'))
      .expect(403);
    expect(direct.body.error.messageKey).toBe('itemAccessForbidden');

    await request(app)
      .get(`/api/v1/lost-found/items/${item.id}`)
      .set('Authorization', bearer('STUDENT'))
      .expect(200);
  });

  it('normalizes Arabic search variants and rejects future occurrence dates', async () => {
    const bag = await createItem('LOST_FOUND_MANAGER', {
      reportType: 'FOUND',
      itemTitle: 'شنطة سوداء',
      description: 'حقيبة سوداء وجدت بالقرب من المكتبة المركزية بالحرم الجامعي.',
      category: 'Bags',
      color: 'Black',
    });
    const phone = await createItem('LOST_FOUND_MANAGER', {
      reportType: 'LOST',
      itemTitle: 'أيفون 13',
      description: 'Lost an iPhone near the medical complex entrance yesterday.',
      category: 'Phones',
      color: 'Silver',
    });

    const bagSearch = await request(app)
      .get('/api/v1/lost-found/items')
      .query({ q: 'شنطه', limit: '100' })
      .set('Authorization', bearer('EMPLOYEE'))
      .expect(200);
    expect(
      (bagSearch.body.data as Array<{ id: string }>).some((entry) => entry.id === bag.id),
    ).toBe(true);

    const phoneSearch = await request(app)
      .get('/api/v1/lost-found/items')
      .query({ q: 'ايفون', limit: '100' })
      .set('Authorization', bearer('EMPLOYEE'))
      .expect(200);
    expect(
      (phoneSearch.body.data as Array<{ id: string }>).some((entry) => entry.id === phone.id),
    ).toBe(true);

    const locationId = await activeLocationId();
    await request(app)
      .post('/api/v1/lost-found/items')
      .set('Authorization', bearer('STUDENT'))
      .field('reportType', 'LOST')
      .field('itemTitle', 'Future dated report')
      .field('description', 'This report tests rejection of future occurrence dates.')
      .field('privateIdentificationDetails', 'Secret mark')
      .field('category', 'Bags')
      .field('locationId', locationId)
      .field('locationDetails', 'Main gate')
      .field('occurrenceDate', new Date(Date.now() + 2 * 86_400_000).toISOString())
      .expect(400);
  });
});

describe('Wave 2 — private evidence delivery', () => {
  it('serves claim evidence only via a valid signed URL or authorized bearer token', async () => {
    const found = await createItem('LOST_FOUND_MANAGER', {
      reportType: 'FOUND',
      itemTitle: uniqueTitle('Evidence target item'),
    });
    const evidenceImage = await sharp({
      create: {
        width: 80,
        height: 60,
        channels: 3,
        background: { r: 20, g: 90, b: 160 },
      },
    })
      .png()
      .toBuffer();

    const claimResponse = await submitClaimRequest('STUDENT', {
      itemId: found.id,
      claimDescription: 'This item is mine and I attached a photo of the identifying mark.',
      identifyingDetailsProvided: 'The photo shows the serial sticker attached to the item.',
    })
      .attach('images', evidenceImage, {
        filename: 'evidence.png',
        contentType: 'image/png',
      })
      .expect(201);

    const claim = claimResponse.body.claim as {
      id: string;
      supportingEvidence: Array<{ url: string; publicId?: string }>;
    };
    expect(claim.supportingEvidence).toHaveLength(1);
    const evidence = claim.supportingEvidence[0]!;
    expect(evidence).not.toHaveProperty('publicId');
    expect(evidence.url).toMatch(
      new RegExp(`^/api/v1/lost-found/claims/${claim.id}/evidence/0\\?exp=\\d+&sig=[a-f0-9]+$`),
    );

    const signed = await request(app).get(evidence.url).expect(200);
    expect(signed.headers['content-type']).toContain('image/webp');
    expect(signed.headers['cache-control']).toBe('private, max-age=300');
    expect(signed.headers['x-content-type-options']).toBe('nosniff');

    const unsignedPath = `/api/v1/lost-found/claims/${claim.id}/evidence/0`;
    await request(app).get(unsignedPath).expect(403);

    const tampered = evidence.url.replace(/sig=([a-f0-9])/, (_match, ch: string) =>
      `sig=${ch === 'a' ? 'b' : 'a'}`,
    );
    await request(app).get(tampered).expect(403);

    const expired = evidence.url.replace(/exp=\d+/, 'exp=1');
    await request(app).get(expired).expect(403);

    await request(app)
      .get(unsignedPath)
      .set('Authorization', bearer('EMPLOYEE'))
      .expect(403);
    await request(app)
      .get(unsignedPath)
      .set('Authorization', bearer('STUDENT'))
      .expect(200);
    await request(app)
      .get(unsignedPath)
      .set('Authorization', bearer('LOST_FOUND_MANAGER'))
      .expect(200);
    await request(app)
      .get(unsignedPath)
      .set('Authorization', 'Bearer not-a-valid-token')
      .expect(403);

    // Private evidence is never statically served under /uploads.
    const storedClaim = await ClaimRequest.findById(claim.id)
      .select('supportingEvidence')
      .lean();
    const publicId = storedClaim?.supportingEvidence?.[0]?.publicId ?? '';
    const privateFilename = publicId.replace(/^local-private:/, '');
    expect(privateFilename.length).toBeGreaterThan(0);
    await request(app)
      .get(`/uploads/claims-private/${encodeURIComponent(privateFilename)}`)
      .expect(404);
    await request(app)
      .get(`/uploads/${encodeURIComponent(privateFilename)}`)
      .expect(404);
  });
});

describe('Wave 2 — admin safeguards, locations and staff notifications', () => {
  it('blocks self-deactivation, self-demotion and last-super-admin demotion', async () => {
    const adminId = userIds.get('SUPER_ADMIN')!;

    const selfDeactivate = await request(app)
      .patch(`/api/v1/users/${adminId}/status`)
      .set('Authorization', bearer('SUPER_ADMIN'))
      .send({ isActive: false })
      .expect(409);
    expect(selfDeactivate.body.error.messageKey).toBe('cannotDeactivateSelf');

    const selfDemote = await request(app)
      .patch(`/api/v1/users/${adminId}`)
      .set('Authorization', bearer('SUPER_ADMIN'))
      .send({ role: 'STUDENT' })
      .expect(409);
    expect(selfDemote.body.error.messageKey).toBe('cannotDemoteSelf');

    const otherActor = new Types.ObjectId().toString();
    await expect(
      updateUserStatusService(otherActor, adminId, false),
    ).rejects.toMatchObject({ statusCode: 409, messageKey: 'lastSuperAdminRequired' });
    await expect(
      updateUserService(otherActor, adminId, { role: 'LOST_FOUND_MANAGER' }),
    ).rejects.toMatchObject({ statusCode: 409, messageKey: 'lastSuperAdminRequired' });
  });

  it('clears optional user and location fields when explicit null is sent', async () => {
    const createdUser = await request(app)
      .post('/api/v1/users')
      .set('Authorization', bearer('SUPER_ADMIN'))
      .send({
        name: 'Clearable Fields User',
        nameAr: 'مستخدم للحقول',
        email: `clearable-${Date.now()}@mansnu.edu.eg`,
        password: 'CampusCare#2026',
        role: 'EMPLOYEE',
        department: 'Temporary Department',
        departmentAr: 'قسم مؤقت',
        contactPhone: '+20 100 000 0000',
      })
      .expect(201);
    const userId = createdUser.body.user.id as string;

    const clearedUser = await request(app)
      .patch(`/api/v1/users/${userId}`)
      .set('Authorization', bearer('SUPER_ADMIN'))
      .send({ department: null, departmentAr: null, contactPhone: null, nameAr: null })
      .expect(200);
    expect(clearedUser.body.user.department).toBeUndefined();
    expect(clearedUser.body.user.contactPhone).toBeUndefined();
    const storedUser = await User.findById(userId).lean();
    expect(storedUser?.department).toBeUndefined();
    expect(storedUser?.nameAr).toBeUndefined();

    const createdLocation = await request(app)
      .post('/api/v1/locations')
      .set('Authorization', bearer('SUPER_ADMIN'))
      .send({
        buildingName: `Clearable Building ${Date.now()}`,
        buildingNameAr: 'مبنى الاختبار',
        floor: 'Ground Floor',
        floorAr: 'الطابق الأرضي',
        room: `R-${Date.now()}`,
        roomAr: 'قاعة',
        locationType: 'ROOM',
        description: 'Temporary description',
        descriptionAr: 'وصف مؤقت',
      })
      .expect(201);
    const locationId = createdLocation.body.location.id as string;

    const clearedLocation = await request(app)
      .patch(`/api/v1/locations/${locationId}`)
      .set('Authorization', bearer('SUPER_ADMIN'))
      .send({ description: null, descriptionAr: null, floorAr: null, roomAr: null })
      .expect(200);
    expect(clearedLocation.body.location.description).toBeUndefined();
    expect(clearedLocation.body.location.floorAr).toBeUndefined();
    const storedLocation = await Location.findById(locationId).lean();
    expect(storedLocation?.description).toBeUndefined();
  });

  it('allows admins to reactivate a deactivated location via the status endpoint', async () => {
    const created = await request(app)
      .post('/api/v1/locations')
      .set('Authorization', bearer('SUPER_ADMIN'))
      .send({
        buildingName: `Reactivation Building ${Date.now()}`,
        buildingNameAr: 'مبنى إعادة التفعيل',
        floor: 'Floor 1',
        room: `RR-${Date.now()}`,
        locationType: 'ROOM',
      })
      .expect(201);
    const locationId = created.body.location.id as string;

    await request(app)
      .delete(`/api/v1/locations/${locationId}`)
      .set('Authorization', bearer('SUPER_ADMIN'))
      .expect(200);

    await request(app)
      .patch(`/api/v1/locations/${locationId}/status`)
      .set('Authorization', bearer('STUDENT'))
      .send({ isActive: true })
      .expect(403);

    const reactivated = await request(app)
      .patch(`/api/v1/locations/${locationId}/status`)
      .set('Authorization', bearer('SUPER_ADMIN'))
      .send({ isActive: true })
      .expect(200);
    expect(reactivated.body.location.isActive).toBe(true);
    expect((await Location.findById(locationId).lean())?.isActive).toBe(true);
  });

  it('links match-confirmed notifications for staff reporters to the item detail page', async () => {
    const title = uniqueTitle('Staff reporter match');
    const lost = await createItem('LOST_FOUND_MANAGER', {
      reportType: 'LOST',
      itemTitle: title,
      description: 'Staff reported losing a black wool scarf near the main library.',
      category: 'Other',
      color: 'Black',
    });
    const found = await createItem('LOST_FOUND_MANAGER', {
      reportType: 'FOUND',
      itemTitle: title,
      description: 'Found a black wool scarf near the main library entrance.',
      category: 'Other',
      color: 'Black',
    });

    const suggestions = await request(app)
      .get('/api/v1/lost-found/matches')
      .query({ status: 'SUGGESTED', itemId: lost.id })
      .set('Authorization', bearer('LOST_FOUND_MANAGER'))
      .expect(200);
    const match = (
      suggestions.body.data as Array<{
        id: string;
        lostItem: { id: string } | null;
        foundItem: { id: string } | null;
      }>
    ).find(
      (entry) => entry.lostItem?.id === lost.id && entry.foundItem?.id === found.id,
    );
    expect(match).toBeDefined();

    await request(app)
      .patch(`/api/v1/lost-found/matches/${match!.id}`)
      .set('Authorization', bearer('LOST_FOUND_MANAGER'))
      .send({ action: 'CONFIRM' })
      .expect(200);

    const notification = await Notification.findOne({
      userId: userIds.get('LOST_FOUND_MANAGER'),
      type: 'MATCH_CONFIRMED',
      relatedEntityId: match!.id,
    }).lean();
    expect(notification).not.toBeNull();
    expect(notification?.linkUrl).toBe(`/lost-found/items/${found.id}`);
  });
});
