# Skills and connected tools

A gateway lists the inputs `skills` and `tools` of `swarm_preview` and `swarm_start` only where its operator turned each on. When the input is not there, say that a run cannot take them here. Send the same value to both calls. How many fit is under [limits](planning.md#limits).

## Skills

`skills` holds skill URIs, taken from `skills_list_available` or `skills_search`; this app needs `skills:read`. Only skills that come with the gateway or are in the person's library can go in: not paid kit skills, and not this one. Their text goes to the model provider and gives the agent no new right. If you omit this input, the gateway may add up to three skills named in the request. For a one-word name, include the word “skill” next to it. Send an empty list for none. `terms.files` in the preview shows what goes in; tell the person. Skills and attached files share the limits for attached files.

## Connected tools

`tools` lets a `research` run read from the person's own connected servers: each entry names the `connection` and the `tool`. This app needs `mcp:discover` and `mcp:invoke`. Only tools marked as read-only work: nothing that writes, no shared connections, no tools built into the gateway or run on a device. Such a run has no web tools, so do not promise web sources. Say before you start it that what the tools answer goes to the model provider and is kept with the run. A refusal says what is wrong, for example `tool_not_usable`: correct that, never drop a tool without telling the person.
