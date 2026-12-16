// The ids of events and packets are short plain ids; anything else is not one.
const PLAIN_ID = /^[A-Za-z0-9]{1,64}$/
export const isPlainId = (id: unknown): id is string =>
  typeof id === "string" && PLAIN_ID.test(id)
