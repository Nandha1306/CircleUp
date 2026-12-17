import type { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';

import {
    createGroup,
    listGroups,
    getGroupById
} from './repositories/group.repository.js';

// Temporary values for local development
const MOCK_USER_ID = '11111111-1111-4111-8111-111111111111';
const MOCK_REGION = 'IN';
const MOCK_GROUP_MIN = 3;

interface CreateGroupBody {
    name: string;
    currency?: string;
}

interface GroupParams {
    groupId: string;
}

export function register(app: FastifyInstance) {

    // Prevent mock endpoints from running outside local development
    if (
        process.env.CIRCLEUP_LOCAL !== '1' ||
        process.env.NODE_ENV === 'production'
    ) {
        return;
    }
     app.register(cors, {
        origin: 'http://127.0.0.1:8085',
        methods: ['GET', 'POST', 'OPTIONS']
    });

    // 1. Create Group
    app.post<{ Body: CreateGroupBody }>(
        '/v1/groups',
        {
            schema: {
                body: {
                    type: 'object',
                    required: ['name'],
                    additionalProperties: false,
                    properties: {
                        name: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 100
                        },
                        currency: {
                            type: 'string',
                            pattern: '^[A-Z]{3}$'
                        }
                    }
                }
            }
        },
        async (request, reply) => {

            const { name, currency = 'INR' } = request.body;

            if (!name.trim()) {
                return reply.code(400).send({
                    message: 'Group name cannot be empty'
                });
            }

            const group = await createGroup(
                name.trim(),
                currency,
                MOCK_USER_ID,
                MOCK_REGION,
                MOCK_GROUP_MIN
            );

            return reply.code(201).send(group);
        }
    );

    // 2. List Groups
    app.get('/v1/groups', async (request, reply) => {

        const groups = await listGroups(
            MOCK_USER_ID,
            MOCK_GROUP_MIN
        );

        return reply.code(200).send(groups);
    });

    // 3. Get Group by ID
    app.get<{ Params: GroupParams }>(
        '/v1/groups/:groupId',
        {
            schema: {
                params: {
                    type: 'object',
                    required: ['groupId'],
                    properties: {
                        groupId: {
                            type: 'string',
                            format: 'uuid'
                        }
                    }
                }
            }
        },
        async (request, reply) => {

            const { groupId } = request.params;

            const group = await getGroupById(
                groupId,
                MOCK_USER_ID,
                MOCK_GROUP_MIN
            );

            if (!group) {
                return reply.code(404).send({
                    message: 'Group not found'
                });
            }

            return reply.code(200).send(group);
        }
    );
}