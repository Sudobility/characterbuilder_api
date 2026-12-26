---
name: characterbuilder-workspaces
description: Use when managing CharacterBuilder workspaces, team access, API keys, or credits - creating an organization, inviting or removing members, changing roles, creating or revoking an API key, checking the credit balance and history, or redeeming a coupon. Trigger on /characterbuilder-workspaces, "create a team workspace", "invite someone to my workspace", "who has access", "create a CharacterBuilder API key", "set up CI access to CharacterBuilder", "how many credits do I have", "what did I spend credits on", "redeem this coupon", "accept my invitation", or "why is my request 403".
---

# CharacterBuilder Workspaces, Access & Credits

Manage workspaces, their members and API keys, and credits through the
CharacterBuilder MCP server at `{{MCP_URL}}`.

For designing characters and generating images, use the
`characterbuilder-characters` skill.

## Object model

- **Workspace (entity)**: `personal` (one per user, cannot be renamed, deleted
  or shared) or `organization`. It owns characters, generations, images and
  one credit balance. An entity has an `id` (UUID) and an `entitySlug`:
  workspace tools take `entitySlug` in the path; product and credit tools take
  the `id` as `entityId`.
- **Roles**: `owner` (everything, including members, invitations and
  deleting the workspace), `manager` (edit the workspace, manage API keys),
  `member` (use the workspace; may list API keys but not create them).
- **Invitation**: sent to an email address; accepted by the person signed in
  with that address.
- **API key** (`cbuilder_...`): belongs to one workspace. It can use the
  product routes (characters, generation, images) and spends that workspace's
  credits. It cannot reach the account, workspace or credit tools.
- **Credits**: 1 per delivered image; small flat costs for `describe_to_spec`
  and `analyze_image_to_spec`. A new workspace gets free starting credits.

## Workflows

### Find where you are

`get_me` (the account), then `list_entities` (workspaces, with the user's role
in each). `get_entity` for one workspace's details.

### Set up a team

1. `create_entity` with a `displayName`.
2. `invite_entity_member` with `email` and `role` (`member` or `manager`).
3. The invitee, signed in with that email: `list_my_invitations`, then
   `accept_invitation` (or `decline_invitation`) with the `token`.
4. `list_entity_members` to confirm; `update_entity_member_role` or
   `remove_entity_member` to adjust. These take the membership `id`, not the
   user id.
5. `list_entity_invitations` shows pending ones; `renew_entity_invitation`
   extends one, `cancel_entity_invitation` withdraws it.

### API keys for scripts and CI

1. `create_entity_api_key` with a `key_name`. The secret `key` is returned
   this once: give it to the user to store, and do not repeat it elsewhere.
2. `list_entity_api_keys` to review; `update_entity_api_key` to rename or
   disable (`is_active: false`); `revoke_entity_api_key` to remove for good.

A headless client connects with the key as a bearer token instead of signing
in:

```json
{
  "mcpServers": {
    "{{SERVER_NAME}}": {
      "type": "http",
      "url": "{{MCP_URL}}",
      "headers": { "Authorization": "Bearer ${CHARACTERBUILDER_API_KEY}" }
    }
  }
}
```

The same header works against the REST API at `{{API_URL}}/api/v1`.

### Credits

- `get_credit_balance` for the workspace's balance.
- `list_credit_usages` for what was spent, `list_credit_purchases` for
  top-ups (both paged with `limit` and `offset`).
- `list_credit_products` shows the packs and how many credits each grants.
  Buying happens in the CharacterBuilder app's checkout, not through these
  tools. `confirm_credit_purchase` only records a store purchase that was
  already made.
- `redeem_credit_coupon` with an 8-character `code` adds its credits to the
  workspace. One redemption per workspace per code; it cannot be undone.

Site admins can issue coupons with `create_credit_coupon` and audit them with
`list_credit_coupons`; everyone else gets 403.

## Gotchas

- Credits belong to the workspace, not the person. Pass `entityId` to the
  credit tools to read or top up a workspace other than the current one.
- `delete_entity` permanently removes an organization and everything in it.
  Confirm with the user first, naming the workspace.
- `remove_entity_member`, `revoke_entity_api_key` and `cancel_entity_invitation`
  take effect at once.
- Only the owner can invite, change roles or remove members. A `403` from one
  of those means the user is a manager or member.
- A personal workspace has no invitations and cannot be edited or deleted.
- An invitation can only be accepted by the account whose email it was sent
  to; anything else answers 403.
- With an API key, the account, workspace and credit tools all answer 403, and
  an `entityId` other than the key's own workspace is refused.
- `dev_topup_credits` works only on development servers.

## MCP server used

The CharacterBuilder MCP server at `{{MCP_URL}}`, served by the CharacterBuilder
API itself. Nothing runs locally. On first use the client opens a browser page
where the user signs in to CharacterBuilder and approves the connection; after
that the tools act as that user.

If the tools are missing, the server is not connected: ask the user to enable
the CharacterBuilder plugin, or to add `{{MCP_URL}}` as an HTTP MCP server, and
stop.
