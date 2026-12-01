# Website credentials and authentication

**Config → Passwords** manages BLACKICE's saved website credentials. The `relay_credentials` tool and corresponding direct tools can use saved credentials without returning password text. Credential helpers are optional; ordinary browser controls remain available for the user's authorized task.

## Credential operations

| Action | Result |
| --- | --- |
| `list` | Account metadata, credential IDs/revisions, and the current `vaultRevision` for an exact HTTPS origin |
| `generate` | Generates and stores an encrypted password; returns its credential handle |
| `save` / `update` | Stores a supplied password or updates a selected vault entry; does not change the website's password |
| `associate` | Adds or removes an exact SSO login origin for the selected saved account |
| `fill` | Fills the selected credential revision into current fields without submitting |
| `authenticate` | Fills and requests submission of one supported native login/signup form |

Vault mutations use a stable `requestId` and the declared revision fields. For `save`, `update`, and `associate`, pass the `vaultRevision` returned by `list` as `expectedRevision`; updating or associating an account also requires its exact `credentialId` and `revision`. A revision conflict means the saved state changed: list it again before preparing a new operation.

For an SSO redirect, `associate` links the selected saved account to the exact `loginOrigin`. Then use that login origin as `origin` and the returned credential revision for `fill`. This does not copy or reveal the password. Changing the saved account or password clears its SSO associations.

## Supported authentication helper

`authenticate` requires the selected credential ID/revision, current tab and document identity, fresh password/username/confirmation refs as applicable, a submit ref, `intent: "login"` or `"signup"`, and a stable request ID.

The helper supports a native form with a same-origin HTTPS POST action and a visible enabled submit control. Password fields must be current editable password inputs. Other form fields retain their existing values, and normal browser validation still applies. Autocomplete hints such as `current-password` or `new-password` are not required.

A JavaScript-only button or a form posting to a different origin is outside this helper's submission contract. When it reports that no submission was attempted, use credential `fill` and the ordinary browser controls to complete the form and submit it. A helper limitation is not evidence that the website cannot be used. Continue within the user's task authorization and inspect the destination for the actual result.

Login or account creation does not by itself establish permission for unrelated operations on that account. Use the task's existing authorization for subsequent actions.

## Receipts and recovery

Use one stable `requestId` for the exact mutation. Retry an uncertain request with identical inputs and that same ID on the same connection, then inspect its saved result. Do not create a new ID to replay an action whose effect remains unknown.

Authentication provides at-most-once dispatch attempts for retained requests. The encrypted vault records an unknown dispatch receipt before native submission and upgrades it to dispatched when the adapter confirms the request. A lost or thrown result remains uncertain and is not blindly replayed after restart. Neither a dispatched receipt nor `submissionRequested: true` proves that the site accepted the login or created the account; inspect the resulting page.

Password masking, protected screenshots, and console/network capture suppression apply to the credential-bearing document. Authentication receipts contain credential handles and dispatch metadata, not password values or page text.

## Implementation and verification scope

The [credential tool contract](../lib/browser-credential-tools.mjs), [native form helper](../desktop/browser-credential-authentication.mjs), and [credential store](../lib/browser-credentials.mjs) define the supported actions and receipt behavior. Controlled HTTPS fixtures exercise synthetic accounts and isolated Electron profiles, including Windows credential storage; they do not establish that every external site's authentication flow succeeds.
