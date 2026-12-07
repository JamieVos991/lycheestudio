// Inloggen en de beheerpagina. De controle zit in de Worker (worker/src/admin.js);
// deze pagina's zijn openbaar en tonen pas iets nadat de Worker het token goedkeurt.
const API = import.meta.env.DEV ? "http://localhost:8787" : "https://lychees-mail.artquake.workers.dev";
const OPSLAG = "lychees-sessie";

const leesToken = () => {
	try {
		return sessionStorage.getItem(OPSLAG);
	} catch {
		return null;
	}
};

async function vraag(pad, opties = {}) {
	const res = await fetch(API + pad, opties);
	const inhoud = await res.json().catch(() => ({}));
	if (!res.ok) throw Object.assign(new Error(inhoud.errors?.[0]?.message ?? "Er ging iets mis"), { status: res.status });
	return inhoud;
}

const huidigeSessie = (token) => vraag("/admin/sessie", { headers: { Authorization: `Bearer ${token}` } });

// knop tijdens een verzoek uit, met een tekst die zegt wat er gebeurt
async function bezig(knop, tekst, werk) {
	const was = knop.textContent;
	knop.disabled = true;
	knop.setAttribute("aria-busy", "true");
	knop.textContent = tekst;
	try {
		return await werk();
	} finally {
		knop.disabled = false;
		knop.removeAttribute("aria-busy");
		knop.textContent = was;
	}
}

const post = (pad, gegevens) =>
	vraag(pad, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(gegevens) });

async function loginPagina(form) {
	const melding = form.querySelector("output");
	const knop = form.querySelector("button");
	const codeForm = document.querySelector("#code-form");
	const codeMelding = codeForm.querySelector("output");
	let id = null;

	// al ingelogd: meteen door
	const token = leesToken();
	if (token) {
		try {
			await huidigeSessie(token);
			return location.replace("/admin.html");
		} catch {
			sessionStorage.removeItem(OPSLAG);
		}
	}

	// stap 1: gebruikersnaam en wachtwoord, daarna komt er een code per mail
	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		melding.textContent = "";
		for (const veld of [form.gebruiker, form.wachtwoord]) veld.removeAttribute("aria-invalid");
		try {
			const uitkomst = await bezig(knop, "Bezig met inloggen", () =>
				post("/login", { gebruiker: form.gebruiker.value, wachtwoord: form.wachtwoord.value }),
			);
			// een Worker zonder inlogcode geeft meteen een token
			if (uitkomst.token) {
				sessionStorage.setItem(OPSLAG, uitkomst.token);
				return location.replace("/admin.html");
			}
			id = uitkomst.id;
			form.wachtwoord.value = "";
			form.hidden = true;
			codeForm.hidden = false;
			codeForm.code.focus();
		} catch (fout) {
			melding.textContent = fout.message;
			if (fout.status === 401 || fout.status === 422) {
				for (const veld of [form.gebruiker, form.wachtwoord]) veld.setAttribute("aria-invalid", "true");
			}
			form.wachtwoord.select();
		}
	});

	// stap 2: de code uit de mail
	codeForm.addEventListener("submit", async (e) => {
		e.preventDefault();
		codeMelding.textContent = "";
		codeForm.code.removeAttribute("aria-invalid");
		try {
			const { token } = await bezig(codeForm.querySelector("[type=submit]"), "Bezig met controleren", () =>
				post("/login/code", { id, code: codeForm.code.value }),
			);
			sessionStorage.setItem(OPSLAG, token);
			location.replace("/admin.html");
		} catch (fout) {
			codeMelding.textContent = fout.message;
			codeForm.code.setAttribute("aria-invalid", "true");
			codeForm.code.select();
		}
	});

	codeForm.querySelector("[data-opnieuw]").addEventListener("click", () => {
		id = null;
		codeForm.reset();
		codeMelding.textContent = "";
		codeForm.hidden = true;
		form.hidden = false;
		form.wachtwoord.focus();
	});
}

async function adminPagina(pagina) {
	const token = leesToken();
	if (!token) return location.replace("/login.html");
	const uitloggen = () => {
		sessionStorage.removeItem(OPSLAG);
		location.replace("/login.html");
	};
	try {
		const { gebruiker } = await huidigeSessie(token);
		pagina.querySelector("[data-gebruiker]").textContent = gebruiker;
	} catch {
		return uitloggen();
	}
	pagina.querySelector("[data-uitloggen]").addEventListener("click", uitloggen);

	// elke aanvraag met het token; een verlopen sessie stuurt terug naar de loginpagina
	const api = async (pad, gegevens) => {
		try {
			return await vraag(pad, {
				method: gegevens ? "POST" : "GET",
				headers: { Authorization: `Bearer ${token}`, ...(gegevens && { "Content-Type": "application/json" }) },
				body: gegevens && JSON.stringify(gegevens),
			});
		} catch (fout) {
			if (fout.status === 401) uitloggen();
			throw fout;
		}
	};
	// een bestand (PDF of zip) ophalen en downloaden
	api.download = async (pad, naam) => {
		const res = await fetch(API + pad, { headers: { Authorization: `Bearer ${token}` } });
		if (res.status === 401) uitloggen();
		if (!res.ok) {
			const inhoud = await res.json().catch(() => ({}));
			throw new Error(inhoud.errors?.[0]?.message ?? "Downloaden mislukt");
		}
		const url = URL.createObjectURL(await res.blob());
		const link = Object.assign(document.createElement("a"), { href: url, download: naam });
		document.body.append(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	};
	const { start } = await import("./beheer-app.js");
	await start(pagina, api);
}

const loginForm = document.querySelector("#login-form");
const admin = document.querySelector("#admin");
if (loginForm) loginPagina(loginForm);
if (admin) adminPagina(admin);
