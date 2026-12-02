import { ConnectionLostError } from "@web/core/network/rpc";

export async function checkRainbowmanMessage(orm, effect, recordId) {
    let message;
    try {
        message = await orm.call("crm.lead", "get_rainbowman_message", [[recordId]]);
    } catch (error) {
        // An online-only effect: offline, the change is saved and nothing is celebrated.
        if (error instanceof ConnectionLostError) {
            return;
        }
        throw error;
    }
    if (message) {
        effect.add({
            message,
            type: "rainbow_man",
        });
    }
}
