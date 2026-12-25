#!/usr/bin/env node
// KXMD Runtime supervisor entry point. Detached child of `kxmd runtime start`.
import { startKxmdRuntimeSupervisor } from "../plugins/kxmd/dist/runtime-supervisor.js";

const supervisor = await startKxmdRuntimeSupervisor({});
process.stdout.write(`kxmd-runtime-supervisor ready runtimeId=${supervisor.runtimeId} port=${supervisor.port}\n`);

