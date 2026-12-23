# imgimg v0.5.3

This release fixes problems with the canvas agent and its conversations. One of them erased part of a conversation when you undid a change on the board.

## Agent

- Undoing a change on the board no longer undoes the agent conversation too.
- When a provider refuses a request, the agent shows the reason and a **Retry** button. Before, there was no Retry, and the message could read "[object Object]".
- If the agent's model cannot read images, the agent continues without them. Before, your message failed. Retrying a message now sends the selected images again.
- A step you left unanswered, or that was cut off when the app closed, no longer makes later messages fail.
- Notes and frames added in one reply no longer land on top of each other. With **Generate without asking first** on, images go into the frame the agent made for them.
- **Stop** works while the agent is still reading your selected images.
- Pressing Enter to confirm Japanese, Chinese or Korean text no longer sends the message.

## Closing the agent panel

- Closing the panel now only hides it. The agent keeps working, and an unsent message is still there when you reopen it. Before, the agent finished one reply and then stalled.
- If **Generate without asking first** is on, the agent can start paid jobs while its panel is closed. To stop it, reopen the panel and press **Stop**, or leave the board.

## Conversations

- Starting a new conversation, or opening another one, right after a reply no longer loses that reply.
- Reopening a board no longer saves a second copy of its conversation. Boards from older versions may get one last copy.
- Opening an old conversation no longer sets the agent working again. You cannot switch conversations while the agent is working.

## Canvas

- Deleting or deselecting an image while you crop, inpaint or outpaint it no longer leaves the board locked without a prompt bar.
- Failed variations, board exports and MCP settings show the reason they failed.

## Upgrading

- Your library does not change if you are coming from v0.5.0 or later. From older versions, the first launch upgrades the database to schema v7 after backing it up.
- On Apple Silicon, download the signed and notarized DMG. On Windows x64, download the unsigned `imgimg-Portable.exe`. Verify downloads against `SHA256SUMS.txt`.
