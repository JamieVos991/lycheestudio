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

async function loginPagina(form) {
	const melding = form.querySelector("output");
	const knop = form.querySelector("button");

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

	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		melding.textContent = "";
		for (const veld of [form.gebruiker, form.wachtwoord]) veld.removeAttribute("aria-invalid");
		knop.disabled = true;
		knop.setAttribute("aria-busy", "true");
		knop.textContent = "Bezig met inloggen";
		try {
			const { token } = await vraag("/login", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ gebruiker: form.gebruiker.value, wachtwoord: form.wachtwoord.value }),
			});
			sessionStorage.setItem(OPSLAG, token);
			location.replace("/admin.html");
		} catch (fout) {
			melding.textContent = fout.message;
			for (const veld of [form.gebruiker, form.wachtwoord]) veld.setAttribute("aria-invalid", "true");
			form.wachtwoord.select();
		} finally {
			knop.disabled = false;
			knop.removeAttribute("aria-busy");
			knop.textContent = "Inloggen";
		}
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
	const { start } = await import("./beheer-app.js");
	await start(pagina, api);
}

const loginForm = document.querySelector("#login-form");
const admin = document.querySelector("#admin");
if (loginForm) loginPagina(loginForm);
if (admin) adminPagina(admin);
