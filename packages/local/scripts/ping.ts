// Connects to the local process of $BATOLIN_HOME (starting it if needed), sends one ping and
// prints the reply. Used by the tests and by cold-start.ts as the smallest real client.
import { Client } from "../src/client.ts";
import { resolveHome } from "../src/home.ts";

const client = await Client.connect(resolveHome());
const reply = await client.request("ping");
client.close();
process.stdout.write(`${JSON.stringify(reply)}\n`);
