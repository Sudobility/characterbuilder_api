/**
 * Tools for `routes/entities.ts`: workspaces (entities), their members,
 * invitations and API keys. These are account routes: they act on the entity
 * named in the path and ignore X-Entity-Id, and entity API keys cannot call them.
 */
import { z } from 'zod';
import type { ToolSpec } from '@sudobility/mcp_service';

const entitySlug = z
  .string()
  .describe('The workspace’s `entitySlug`, from list_entities (not its UUID).');

const roleInput = z.enum(['manager', 'member']);

export const entityTools: ToolSpec[] = [
  {
    name: 'list_entities',
    description:
      'List the workspaces (entities) the signed-in user belongs to: their personal one and any organizations. Each has id (UUID), entitySlug, displayName, ' +
      'entityType ("personal" or "organization") and the user’s role. Use `id` as the `entityId` of product tools and `entitySlug` in the workspace tools. Start here.',
    route: 'GET /api/v1/entities',
  },
  {
    name: 'create_entity',
    description:
      'Create an organization workspace owned by the signed-in user. Returns the new entity (id, entitySlug, displayName, ...). It starts with its own credit balance and no characters.',
    route: 'POST /api/v1/entities',
    input: {
      displayName: z.string().trim().min(1).describe('The workspace’s name.'),
      description: z.string().optional().describe('What the workspace is for.'),
    },
  },
  {
    name: 'get_entity',
    description:
      'Get one workspace and the caller’s role in it. Returns the entity plus `userRole` ("owner", "manager" or "member"). Members only.',
    route: 'GET /api/v1/entities/:entitySlug',
    input: { entitySlug },
  },
  {
    name: 'update_entity',
    description:
      'Rename an organization workspace or change its description. Returns the updated entity. Owner or manager only; a personal workspace cannot be edited.',
    route: 'PUT /api/v1/entities/:entitySlug',
    input: {
      entitySlug,
      displayName: z.string().trim().min(1).max(100).describe('The new name, 1-100 characters. Required even when only the description changes.'),
      description: z.string().optional().describe('The new description; cut at 500 characters.'),
    },
  },
  {
    name: 'delete_entity',
    description:
      'Permanently delete an organization workspace with everything in it: characters, generations, images, credits, members and API keys. Irreversible. Owner only; ' +
      'a personal workspace cannot be deleted.',
    route: 'DELETE /api/v1/entities/:entitySlug',
    input: { entitySlug },
  },
  {
    name: 'list_entity_api_keys',
    description:
      'List a workspace’s API keys (id, name, prefix, active flag, last use). The secret values are never returned after creation. Any member can list them.',
    route: 'GET /api/v1/entities/:entitySlug/api-keys',
    input: { entitySlug },
  },
  {
    name: 'create_entity_api_key',
    description:
      'Create an API key (`cbuilder_...`) for a workspace. The response carries the secret `key` this one time only: show it to the user to store. ' +
      'A key acts in that workspace on the product routes (characters, generation, images) and spends its credits; it cannot reach account, workspace or credit routes. ' +
      'Owner or manager only.',
    route: 'POST /api/v1/entities/:entitySlug/api-keys',
    input: {
      entitySlug,
      key_name: z.string().trim().min(1).max(255).describe('A label for the key, 1-255 characters.'),
    },
  },
  {
    name: 'update_entity_api_key',
    description:
      'Rename an API key or switch it on or off. Give `key_name`, `is_active`, or both. Returns the updated key record. A deactivated key stops authenticating until reactivated. ' +
      'Owner or manager only.',
    route: 'PUT /api/v1/entities/:entitySlug/api-keys/:keyId',
    input: {
      entitySlug,
      keyId: z.string().describe('The key’s id, from list_entity_api_keys.'),
      key_name: z.string().trim().min(1).max(255).optional().describe('New label, 1-255 characters.'),
      is_active: z.boolean().optional().describe('false to disable the key, true to enable it again.'),
    },
  },
  {
    name: 'revoke_entity_api_key',
    description:
      'Revoke an API key for good. Anything using it stops working at once. Irreversible. Owner or manager only.',
    route: 'DELETE /api/v1/entities/:entitySlug/api-keys/:keyId',
    input: {
      entitySlug,
      keyId: z.string().describe('The key’s id, from list_entity_api_keys.'),
    },
  },
  {
    name: 'list_entity_members',
    description:
      'List a workspace’s members: membership id, userId, role, and the user’s email and name. Members only.',
    route: 'GET /api/v1/entities/:entitySlug/members',
    input: { entitySlug },
  },
  {
    name: 'update_entity_member_role',
    description:
      'Change a member’s role to manager or member. Returns the updated membership. Owner only; the owner’s own role cannot be changed this way.',
    route: 'PUT /api/v1/entities/:entitySlug/members/:memberId',
    input: {
      entitySlug,
      memberId: z.string().describe('The membership `id` from list_entity_members (not the userId).'),
      role: roleInput.describe('The new role.'),
    },
  },
  {
    name: 'remove_entity_member',
    description:
      'Remove a member from a workspace. They lose access to its characters, images and credits at once. Owner only.',
    route: 'DELETE /api/v1/entities/:entitySlug/members/:memberId',
    input: {
      entitySlug,
      memberId: z.string().describe('The membership `id` from list_entity_members (not the userId).'),
    },
  },
  {
    name: 'list_entity_invitations',
    description:
      'List a workspace’s pending invitations (id, email, role, expiry). Owner only.',
    route: 'GET /api/v1/entities/:entitySlug/invitations',
    input: { entitySlug },
  },
  {
    name: 'invite_entity_member',
    description:
      'Invite someone to a workspace by email. Returns the invitation. They join by accepting it while signed in with that email address. Owner only; a personal workspace cannot have invitations.',
    route: 'POST /api/v1/entities/:entitySlug/invitations',
    input: {
      entitySlug,
      email: z.string().describe('Email address of the person to invite.'),
      role: roleInput.optional().describe('Role they get on joining. Default "member".'),
    },
  },
  {
    name: 'renew_entity_invitation',
    description:
      'Extend a pending invitation’s expiry. Returns the renewed invitation. Owner only.',
    route: 'PUT /api/v1/entities/:entitySlug/invitations/:invitationId',
    input: {
      entitySlug,
      invitationId: z.string().describe('The invitation’s id, from list_entity_invitations.'),
    },
  },
  {
    name: 'cancel_entity_invitation',
    description:
      'Cancel a pending invitation so it can no longer be accepted. Owner only.',
    route: 'DELETE /api/v1/entities/:entitySlug/invitations/:invitationId',
    input: {
      entitySlug,
      invitationId: z.string().describe('The invitation’s id, from list_entity_invitations.'),
    },
  },
  {
    name: 'list_my_invitations',
    description:
      'List the pending workspace invitations addressed to the signed-in user’s email. Each carries the `token` that accept_invitation and decline_invitation take.',
    route: 'GET /api/v1/invitations',
  },
  {
    name: 'accept_invitation',
    description:
      'Accept a workspace invitation: the signed-in user becomes a member with the invited role. Only works when the invitation was sent to their email address.',
    route: 'POST /api/v1/invitations/:token/accept',
    input: { token: z.string().describe('The invitation `token`, from list_my_invitations.') },
  },
  {
    name: 'decline_invitation',
    description:
      'Decline a workspace invitation. It cannot be accepted afterwards. Only works when the invitation was sent to the signed-in user’s email address.',
    route: 'POST /api/v1/invitations/:token/decline',
    input: { token: z.string().describe('The invitation `token`, from list_my_invitations.') },
  },
];
