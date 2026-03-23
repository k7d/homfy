// Example script: using actions in automations

import { log, trigger } from "homfy";
import $ from "../schema/index.js";

// Toggle the living room light every day at 8:00 AM
trigger({
  when: () => $.clock.time.is({ hour: 8, minute: 0, second: 0 }),
  then: async () => {
    const result = await $.livingRoomLight.toggle();
    log.info(`Morning toggle: ${JSON.stringify(result)}`);
  },
});

// Flash the living room light when the kitchen light turns on
trigger({
  when: () => $.kitchenLight.on.eq(true),
  then: async () => {
    const result = await $.livingRoomLight.flash(2);
    log.info(`Flash result: ${JSON.stringify(result)}`);
  },
});
