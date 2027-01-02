import { InTurn } from "../../src/picker/ProjectPicker"

export const immediately: InTurn = (job) => job()

// An address nothing answers, so no suite but DemoProject.test.ts can take the demo's project lock.
export const NO_DEMO = "http://127.0.0.1:1/no-demo-here/"
