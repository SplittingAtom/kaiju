import { obj, str, uuid } from "../../json.js";

export // --- Break-glass -------------------------------------------------------------------------

const person = obj({ id: uuid, name: str, email: str });
