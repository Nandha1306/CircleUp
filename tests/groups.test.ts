import {
    describe,
    it,
    expect,
    vi,
    beforeEach,
    afterEach
} from 'vitest';

import { createService } from '../packages/server/index.js';
import { register } from '../services/groups/src/routes.js';

import {
    createGroup,
    listGroups,
    getGroupById
} from '../services/groups/src/repositories/group.repository.js';

vi.mock(
    '../services/groups/src/repositories/group.repository.js',
    () => ({
        createGroup: vi.fn(),
        listGroups: vi.fn(),
        getGroupById: vi.fn()
    })
);

const group = {
    id: '860c632c-b062-4875-bd5a-57bd75f15ea9',
    name: 'College Friends',
    currency: 'INR',
    status: 'forming',
    ownerId: '11111111-1111-4111-8111-111111111111',
    memberCount: 1
};

describe('Groups REST API', () => {

    beforeEach(() => {
        vi.resetAllMocks();
        vi.stubEnv('CIRCLEUP_LOCAL', '1');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    // Test 1 - Create group
    it('creates a group successfully', async () => {

        vi.mocked(createGroup).mockResolvedValue(group);

        const app = createService('groups', register);

        try {
            const response = await app.inject({
                method: 'POST',
                url: '/v1/groups',
                payload: {
                    name: 'College Friends',
                    currency: 'INR'
                }
            });

            expect(response.statusCode).toBe(201);
            expect(response.json()).toEqual(group);

            expect(createGroup).toHaveBeenCalledWith(
                group.name,
                group.currency,
                group.ownerId,
                'IN',
                3
            );

        } finally {
            await app.close();
        }
    });

    // Test 2 - List groups
    it('lists groups successfully', async () => {

        vi.mocked(listGroups).mockResolvedValue({
            items: [group]
        });

        const app = createService('groups', register);

        try {
            const response = await app.inject({
                method: 'GET',
                url: '/v1/groups'
            });

            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual({
                items: [group]
            });

        } finally {
            await app.close();
        }
    });

    // Test 3 - Get group by ID
    it('retrieves a group by ID', async () => {

        vi.mocked(getGroupById).mockResolvedValue(group);

        const app = createService('groups', register);

        try {
            const response = await app.inject({
                method: 'GET',
                url: `/v1/groups/${group.id}`
            });

            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual(group);

        } finally {
            await app.close();
        }
    });

    // Test 4 - Empty group name
    it('rejects an empty group name', async () => {

        const app = createService('groups', register);

        try {
            const response = await app.inject({
                method: 'POST',
                url: '/v1/groups',
                payload: {
                    name: '',
                    currency: 'INR'
                }
            });

            expect(response.statusCode).toBe(400);
            expect(createGroup).not.toHaveBeenCalled();

        } finally {
            await app.close();
        }
    });

    // Test 5 - Invalid currency
    it('rejects an invalid currency', async () => {

        const app = createService('groups', register);

        try {
            const response = await app.inject({
                method: 'POST',
                url: '/v1/groups',
                payload: {
                    name: 'College Friends',
                    currency: 'INVALID'
                }
            });

            expect(response.statusCode).toBe(400);
            expect(createGroup).not.toHaveBeenCalled();

        } finally {
            await app.close();
        }
    });

    // Test 6 - Nonexistent group
    it('returns 404 for a nonexistent group', async () => {

        vi.mocked(getGroupById).mockResolvedValue(null);

        const app = createService('groups', register);

        try {
            const response = await app.inject({
                method: 'GET',
                url: '/v1/groups/99999999-9999-4999-8999-999999999999'
            });

            expect(response.statusCode).toBe(404);

            expect(response.json()).toEqual({
                message: 'Group not found'
            });

        } finally {
            await app.close();
        }
    });

    // Test 7 - Invalid UUID
    it('rejects an invalid group UUID', async () => {

        const app = createService('groups', register);

        try {
            const response = await app.inject({
                method: 'GET',
                url: '/v1/groups/123'
            });

            expect(response.statusCode).toBe(400);
            expect(getGroupById).not.toHaveBeenCalled();

        } finally {
            await app.close();
        }
    });

});