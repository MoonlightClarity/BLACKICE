// Every action on this built-in tool only retrieves previously archived task data.
// Keep mutation-capable work on a separate tool with its own admission policy.
export const CONTEXT_READ_ACTIONS = Object.freeze({
  read: {required: [], optional: ['reference', 'offset', 'maxBytes']},
  list: {required: [], optional: ['limit']},
  form_fields: {required: ['reference'], optional: ['startField']},
  discovery_items: {required: ['reference'], optional: ['startItem']},
  search: {required: ['needle'], optional: ['reference', 'startOffset', 'limit']},
});
