// Een eenvoudige zip zonder compressie (PDF's zijn al gecomprimeerd), genoeg voor de export.
const TABEL = new Uint32Array(256).map((_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c;
});

function crc32(bytes) {
	let c = 0xffffffff;
	for (const b of bytes) c = TABEL[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

// bestanden: [{ naam, inhoud: Uint8Array }]
export function maakZip(bestanden) {
	const tekst = new TextEncoder();
	const delen = [];
	const centraal = [];
	let positie = 0;
	const nu = new Date();
	const tijd = (nu.getHours() << 11) | (nu.getMinutes() << 5) | (nu.getSeconds() >> 1);
	const datum = ((nu.getFullYear() - 1980) << 9) | ((nu.getMonth() + 1) << 5) | nu.getDate();

	for (const { naam, inhoud } of bestanden) {
		const naamBytes = tekst.encode(naam);
		const crc = crc32(inhoud);
		const kop = new DataView(new ArrayBuffer(30));
		kop.setUint32(0, 0x04034b50, true);
		kop.setUint16(4, 20, true);
		kop.setUint16(6, 0x0800, true); // namen in UTF-8
		kop.setUint16(10, tijd, true);
		kop.setUint16(12, datum, true);
		kop.setUint32(14, crc, true);
		kop.setUint32(18, inhoud.length, true);
		kop.setUint32(22, inhoud.length, true);
		kop.setUint16(26, naamBytes.length, true);
		delen.push(new Uint8Array(kop.buffer), naamBytes, inhoud);

		const regel = new DataView(new ArrayBuffer(46));
		regel.setUint32(0, 0x02014b50, true);
		regel.setUint16(4, 20, true);
		regel.setUint16(6, 20, true);
		regel.setUint16(8, 0x0800, true);
		regel.setUint16(12, tijd, true);
		regel.setUint16(14, datum, true);
		regel.setUint32(16, crc, true);
		regel.setUint32(20, inhoud.length, true);
		regel.setUint32(24, inhoud.length, true);
		regel.setUint16(28, naamBytes.length, true);
		regel.setUint32(42, positie, true);
		centraal.push(new Uint8Array(regel.buffer), naamBytes);
		positie += 30 + naamBytes.length + inhoud.length;
	}

	const grootte = centraal.reduce((som, d) => som + d.length, 0);
	const eind = new DataView(new ArrayBuffer(22));
	eind.setUint32(0, 0x06054b50, true);
	eind.setUint16(8, bestanden.length, true);
	eind.setUint16(10, bestanden.length, true);
	eind.setUint32(12, grootte, true);
	eind.setUint32(16, positie, true);
	return new Blob([...delen, ...centraal, new Uint8Array(eind.buffer)], { type: "application/zip" });
}
