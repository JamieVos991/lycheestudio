// fout met een statuscode voor de bezoeker
export class Afwijzing extends Error {
	constructor(status, melding) {
		super(melding);
		this.status = status;
	}
}
