// TypeScript types guide developers; these runtime schemas validate actual HTTP JSON.
const email = {
  type: 'string',
  format: 'email',
  maxLength: 254,
};

// Body of "send me a sign-in code".
export const requestOtpSchema = {
  body: {
    type: 'object',
    required: ['email'],
    additionalProperties: false,
    properties: { email },
  },
};

// Body of "check my code"; profile is only needed for a new account.
export const verifyOtpSchema = {
  body: {
    type: 'object',
    required: ['email', 'code'],
    additionalProperties: false,
    properties: {
      email,
      code: { type: 'string', pattern: '^[0-9]{6}$' },
      admin: { type: 'boolean' },
      profile: {
        type: 'object',
        required: ['displayName', 'dateOfBirth', 'region', 'consentVersion'],
        additionalProperties: false,
        properties: {
          displayName: { type: 'string', minLength: 1, maxLength: 80 },
          dateOfBirth: { type: 'string', format: 'date' },
          region: { type: 'string', pattern: '^[A-Z]{2}$' },
          consentVersion: { type: 'string', minLength: 1, maxLength: 40 },
        },
      },
    },
  },
};

// Body of "refresh my session"; web clients send the cookie instead.
export const refreshSchema = {
  body: {
    type: 'object',
    additionalProperties: false,
    properties: {
      refreshToken: { type: 'string', minLength: 16, maxLength: 512 },
    },
  },
};
