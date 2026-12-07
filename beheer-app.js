// De beheerpagina zelf: agenda, facturen, klanten en vaste kosten.
// Alle gegevens komen uit de Worker (worker/src/beheer.js); deze module tekent ze alleen.

const TABS = ["agenda", "facturen", "klanten", "kosten", "jaar", "btw"];
const MAANDEN = Array.from({ length: 12 }, (_, i) =>
	new Intl.DateTimeFormat("nl-NL", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2026, i, 15))),
);

const ontsnap = (tekst) =>
	String(tekst ?? "").replace(/[&<>"']/g, (t) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[t]);

const geld = (centen, valuta = "EUR") =>
	new Intl.NumberFormat("nl-NL", { style: "currency", currency: valuta }).format(centen / 100);

const alsDatum = (iso) => new Date(`${iso}T12:00:00Z`);
const datumKort = (iso) =>
	new Intl.DateTimeFormat("nl-NL", { day: "numeric", month: "short", timeZone: "UTC" }).format(alsDatum(iso));
const datumMetJaar = (iso) =>
	new Intl.DateTimeFormat("nl-NL", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(alsDatum(iso));
const maandNaam = (jjjjmm) =>
	new Intl.DateTimeFormat("nl-NL", { month: "long", year: "numeric", timeZone: "UTC" }).format(alsDatum(`${jjjjmm}-15`));
const weekdag = (iso) => new Intl.DateTimeFormat("nl-NL", { weekday: "long", timeZone: "UTC" }).format(alsDatum(iso));

const bedragTekst = (getal) => getal.toFixed(2).replace(".", ",");
// prullenbak (lucide trash-2), kleurt mee met de tekst
const PRULLENBAK = `<svg class="icoon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>`;

// lucide download en mail
const DOWNLOAD = `<svg class="icoon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg>`;
const MAIL = `<svg class="icoon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7"/><rect x="2" y="4" width="20" height="16" rx="2"/></svg>`;

// rubrieken van de btw-aangifte per tarief
const RUBRIEK = { 21: "1a, hoog tarief", 9: "1b, laag tarief", 0: "1e, 0% of verlegd" };

// lucide file-minus
const CREDIT = `<svg class="icoon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 15h6"/></svg>`;

// nog te betalen: niet betaald, geen creditfactuur en niet gecrediteerd
const openstaand = (f) => !f.betaald_op && f.soort !== "credit" && !f.gecrediteerd_door;

const SOORT = {
	factuur: "Gaat automatisch de deur uit",
	klant: "Klant betaalt",
	belasting: "Belastingdienst",
	kosten: "Afschrijving",
	herinnering: "Gaat automatisch naar de klant",
};

export async function start(pagina, api) {
	let gegevens;
	const $ = (kiezer) => pagina.querySelector(kiezer);
	const fout = $("[data-fout]");

	// ---- tabbladen, onthouden in de URL ----
	function toonTab() {
		const tab = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "agenda";
		for (const naam of TABS) {
			document.getElementById(naam).hidden = naam !== tab;
			const link = pagina.querySelector(`.app-tabs a[href="#${naam}"]`);
			if (naam === tab) link.setAttribute("aria-current", "page");
			else link.removeAttribute("aria-current");
		}
	}
	addEventListener("hashchange", () => {
		toonTab();
		scrollTo(0, 0);
	});

	// ---- gegevens ----
	async function laad() {
		pagina.setAttribute("aria-busy", "true");
		try {
			gegevens = await api("/admin/overzicht");
			fout.hidden = true;
			teken();
		} catch (e) {
			fout.textContent = `Laden mislukt: ${e.message}`;
			fout.hidden = false;
		} finally {
			pagina.removeAttribute("aria-busy");
		}
	}

	function teken() {
		const { ontbrekend } = gegevens;
		const waarschuwing = $("[data-ontbrekend]");
		waarschuwing.hidden = ontbrekend.length === 0;
		waarschuwing.textContent = `Er gaan nog geen facturen de deur uit: vul ${ontbrekend.join(", ")} in bij de bedrijfsgegevens in worker/wrangler.toml.`;
		tekenAgenda();
		tekenFacturen();
		tekenKlanten();
		tekenKosten();
		tekenBtw();
		tekenJaar();
	}

	function perMaandTekst() {
		return gegevens.kostenPerMaand === null ? "Koers niet beschikbaar" : geld(gegevens.kostenPerMaand);
	}

	function tekenAgenda() {
		// openstaande facturen plus wat deze maand nog automatisch de deur uit gaat
		const maand = gegevens.vandaag.slice(0, 7);
		const open =
			gegevens.facturen.filter(openstaand).reduce((som, f) => som + f.totaal, 0) +
			gegevens.klanten.filter((k) => k.volgende?.startsWith(maand)).reduce((som, k) => som + k.totaal, 0);
		$("[data-openstaand]").textContent = geld(open);
		$("[data-kosten-maand]").textContent = perMaandTekst();

		const lijst = $("[data-agenda]");
		if (!gegevens.agenda.length) {
			lijst.innerHTML = `<li class="leeg">Niets in de komende 60 dagen.</li>`;
			return;
		}
		lijst.innerHTML = gegevens.agenda
			.map((p) => {
				const vandaag = p.datum === gegevens.vandaag;
				return `<li class="agenda-punt" data-soort="${p.soort}"${p.teLaat ? ' data-te-laat' : ""}>
					<time datetime="${p.datum}"><span class="agenda-dag">${datumKort(p.datum)}</span><span class="agenda-weekdag">${vandaag ? "vandaag" : weekdag(p.datum)}</span></time>
					<div class="agenda-wat">
						<p class="agenda-titel">${ontsnap(p.titel)}</p>
						<p class="agenda-soort">${p.teLaat ? "Te laat, vervallen op " + datumMetJaar(p.datum) : SOORT[p.soort]}</p>
					</div>
					<p class="agenda-bedrag">${p.bedrag != null ? (p.soort === "kosten" ? "− " : "") + geld(p.bedrag, p.valuta) : ""}</p>
					<p class="agenda-actie">${
						p.nummer
							? `<button type="button" class="knop-icoon" title="Factuur verwijderen" data-verwijder-factuur="${ontsnap(p.nummer)}">${PRULLENBAK}<span class="verborgen">Factuur ${ontsnap(p.nummer)} verwijderen</span></button>`
							: p.soort === "factuur"
								? `<button type="button" class="knop-icoon" title="Deze factuur overslaan" data-overslaan="${ontsnap(p.klant_id)}" data-maand="${p.maand}">${PRULLENBAK}<span class="verborgen">${ontsnap(p.titel)} van ${maandNaam(p.maand)} overslaan</span></button>`
								: ""
					}</p>
				</li>`;
			})
			.join("");
	}

	function tekenFacturen() {
		const doos = $("[data-facturen]");
		if (!gegevens.facturen.length) {
			doos.innerHTML = `<p class="leeg">Nog geen facturen. ${
				gegevens.klanten.some((k) => k.volgende)
					? `De eerste gaat op ${datumMetJaar(gegevens.klanten.map((k) => k.volgende).filter(Boolean).sort()[0])} de deur uit.`
					: "Voeg eerst een klant toe."
			}</p>`;
			return;
		}
		doos.innerHTML = `<div class="tabel-schuif"><table class="tabel">
			<thead><tr><th scope="col">Nummer</th><th scope="col">Klant</th><th scope="col">Waarvoor</th><th scope="col" class="getal">Totaal</th><th scope="col">Vervalt</th><th scope="col">Betaald</th><th scope="col"><span class="verborgen">Acties</span></th></tr></thead>
			<tbody>${gegevens.facturen
				.map((f) => {
					const teLaat = openstaand(f) && f.vervaldatum < gegevens.vandaag;
					const credit = f.soort === "credit";
					return `<tr${teLaat ? " data-te-laat" : ""}>
						<td>${ontsnap(f.nummer)}</td>
						<td>${ontsnap(f.klant_naam)}</td>
						<td>${credit ? `Creditfactuur voor ${ontsnap(f.credit_voor)}` : f.maand ? maandNaam(f.maand) : ontsnap(f.omschrijving)}${f.gecrediteerd_door ? `<span class="tabel-sub">gecrediteerd met ${ontsnap(f.gecrediteerd_door)}</span>` : ""}</td>
						<td class="getal">${geld(f.totaal)}</td>
						<td>${credit ? "" : datumMetJaar(f.vervaldatum)}${teLaat ? ' <span class="label-fout">te laat</span>' : ""}${
								f.herinnering1_op && openstaand(f)
									? `<span class="tabel-sub">${f.herinnering2_op ? "2 herinneringen" : "herinnerd"} op ${datumKort(f.herinnering2_op ?? f.herinnering1_op)}</span>`
									: ""
							}</td>
						<td>${
							credit || (f.gecrediteerd_door && !f.betaald_op)
								? '<span class="label-stil">n.v.t.</span>'
								: `<label class="vink"><input type="checkbox" aria-label="Factuur ${ontsnap(f.nummer)} betaald" data-betaald="${ontsnap(f.nummer)}"${f.betaald_op ? " checked" : ""} />
							${f.betaald_op ? `<span>${datumMetJaar(f.betaald_op)}${f.betaald_via === "mollie" ? ' <span class="label-stil">via Mollie</span>' : ""}</span>` : ""}</label>`
						}</td>
						<td class="actie"><span class="acties">${
							f.heeft_pdf
								? `<button type="button" class="knop-icoon" title="PDF downloaden" data-pdf="${ontsnap(f.nummer)}">${DOWNLOAD}<span class="verborgen">PDF van factuur ${ontsnap(f.nummer)} downloaden</span></button><button type="button" class="knop-icoon" title="Opnieuw mailen naar de klant" data-opnieuw="${ontsnap(f.nummer)}">${MAIL}<span class="verborgen">Factuur ${ontsnap(f.nummer)} opnieuw mailen</span></button>`
								: ""
						}${
							credit || f.gecrediteerd_door
								? ""
								: `<button type="button" class="knop-icoon" title="Crediteren" data-crediteer="${ontsnap(f.nummer)}">${CREDIT}<span class="verborgen">Factuur ${ontsnap(f.nummer)} crediteren</span></button>`
						}<button type="button" class="knop-icoon" title="Factuur verwijderen" data-verwijder-factuur="${ontsnap(f.nummer)}">${PRULLENBAK}<span class="verborgen">Factuur ${ontsnap(f.nummer)} verwijderen</span></button></span></td>
					</tr>`;
				})
				.join("")}</tbody></table></div>`;
	}

	function tekenKlanten() {
		const doos = $("[data-klanten]");
		if (!gegevens.klanten.length) {
			doos.innerHTML = `<p class="leeg">Nog geen klanten. Een klant die je toevoegt, krijgt vanaf de datum die je kiest elke maand een factuur.</p>`;
			return;
		}
		doos.innerHTML = `<div class="tabel-schuif"><table class="tabel">
			<thead><tr><th scope="col">Klant</th><th scope="col">Factuur naar</th><th scope="col" class="getal">Per maand, incl. btw</th><th scope="col">Volgende factuur</th><th scope="col"><span class="verborgen">Acties</span></th></tr></thead>
			<tbody>${gegevens.klanten
				.map(
					(k) => `<tr${k.actief ? "" : " data-uit"}>
						<td>${ontsnap(k.naam)}</td>
						<td>${ontsnap(k.email)}</td>
						<td class="getal">${geld(k.totaal)}</td>
						<td>${k.actief ? (k.volgende ? datumMetJaar(k.volgende) : "") : "Gepauzeerd"}</td>
						<td class="actie"><button type="button" class="knop-tekst" data-wijzig-klant="${ontsnap(k.id)}">Wijzigen<span class="verborgen"> ${ontsnap(k.naam)}</span></button></td>
					</tr>`,
				)
				.join("")}</tbody></table></div>`;
	}

	function tekenKosten() {
		const doos = $("[data-kosten]");
		if (!gegevens.kosten.length) {
			doos.innerHTML = `<p class="leeg">Nog geen vaste kosten. Voeg je abonnementen toe, zoals Claude, je domein of je hosting.</p>`;
			return;
		}
		const koers = gegevens.koers;
		doos.innerHTML = `<div class="tabel-schuif"><table class="tabel">
			<thead><tr><th scope="col">Product</th><th scope="col" class="getal">Bedrag</th><th scope="col">Afschrijving</th><th scope="col" class="getal">Per maand in euro</th><th scope="col"><span class="verborgen">Acties</span></th></tr></thead>
			<tbody>${gegevens.kosten
				.map((k) => {
					const euro = k.valuta === "USD" ? (koers ? k.bedrag * koers : null) : k.bedrag;
					const maand = euro === null ? null : k.periode === "jaar" ? euro / 12 : euro;
					return `<tr${k.actief ? "" : " data-uit"}>
						<td>${ontsnap(k.naam)}${k.actief ? "" : ' <span class="label-stil">gestopt</span>'}</td>
						<td class="getal">${geld(k.bedrag, k.valuta)}</td>
						<td>${k.periode === "jaar" ? `Elk jaar op ${k.dag} ${MAANDEN[k.maand - 1]}` : `Elke maand op de ${k.dag}e`}${k.vanaf > gegevens.vandaag ? `, vanaf ${datumMetJaar(k.vanaf)}` : ""}</td>
						<td class="getal">${!k.actief ? "" : maand === null ? "Onbekend" : geld(Math.round(maand))}</td>
						<td class="actie"><button type="button" class="knop-tekst" data-wijzig-kosten="${k.id}">Wijzigen<span class="verborgen"> ${ontsnap(k.naam)}</span></button></td>
					</tr>`;
				})
				.join("")}</tbody>
			<tfoot><tr><th scope="row" colspan="3">Totaal per maand</th><td class="getal">${perMaandTekst()}</td><td></td></tr></tfoot>
			</table></div>
			${gegevens.kosten.some((k) => k.valuta === "USD") && koers ? `<p class="voetnoot">Dollars omgerekend tegen de ECB-koers van vandaag: 1 dollar is ${new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 4 }).format(koers)} euro.</p>` : ""}`;
	}

	// ---- jaaroverzicht en geld opzij ----
	function tekenJaar() {
		const j = gegevens.jaar;
		$("[data-jaar-kop]").textContent = `Jaaroverzicht ${j.jaar}`;
		$("[data-opzij-btw]").textContent = geld(j.btwOpen);
		$("[data-opzij-ib]").textContent = geld(j.ib);
		$("[data-opzij-ib-uitleg]").textContent = `${j.ibPercentage}% van je winst tot nu toe (${geld(j.winst)}), een schatting`;
		$("[data-opzij-totaal]").textContent = geld(j.opzij);
		$("[data-jaar-koers]").hidden = !j.koersOntbreekt;
		tekenGrafiek(j);
		$("[data-jaar-tabel]").innerHTML = `<table class="tabel">
			<thead><tr><th scope="col">Maand</th><th scope="col" class="getal">Omzet excl. btw</th><th scope="col" class="getal">Vaste kosten</th><th scope="col" class="getal">Over</th></tr></thead>
			<tbody>${j.maanden
				.filter((m) => m.voorbij)
				.map((m) => `<tr><td>${maandNaam(m.maand)}</td><td class="getal">${geld(m.omzet)}</td><td class="getal">${geld(m.kosten)}</td><td class="getal">${geld(m.winst)}</td></tr>`)
				.join("")}</tbody>
			<tfoot><tr><th scope="row">Totaal</th><td class="getal">${geld(j.omzet)}</td><td class="getal">${geld(j.kosten)}</td><td class="getal">${geld(j.winst)}</td></tr></tfoot>
		</table>`;
	}

	// staafjes per maand: omzet en vaste kosten naast elkaar, met een tooltip per maand
	function tekenGrafiek(j) {
		const B = 720, H = 240, LINKS = 56, ONDER = 28, BOVEN = 12;
		const band = (B - LINKS) / 12;
		const staaf = Math.min(18, (band - 14) / 2);
		const hoogste = Math.max(...j.maanden.flatMap((m) => [m.omzet, m.kosten]), 1);
		// een ronde schaal: 1, 2 of 5 maal een macht van 10, in hele euro's
		const stap = (() => {
			const ruw = hoogste / 100 / 4;
			const macht = 10 ** Math.floor(Math.log10(Math.max(ruw, 1)));
			return [1, 2, 5, 10].map((f) => f * macht).find((s) => s >= ruw) * 100;
		})();
		const top = Math.ceil(hoogste / stap) * stap;
		const y = (c) => BOVEN + (H - BOVEN - ONDER) * (1 - c / top);
		const basis = y(0);
		const kort = (c) => new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", notation: "compact", maximumFractionDigits: 1 }).format(c / 100);
		// alleen de bovenkant afgerond, vierkant op de basislijn
		const pad = (x, w, c) => {
			const h = basis - y(c);
			if (h <= 0) return "";
			const r = Math.min(4, h, w / 2);
			return `M${x},${basis}V${basis - h + r}Q${x},${basis - h} ${x + r},${basis - h}H${x + w - r}Q${x + w},${basis - h} ${x + w},${basis - h + r}V${basis}Z`;
		};
		const lijnen = Array.from({ length: Math.round(top / stap) + 1 }, (_, i) => i * stap)
			.map((c) => `<line x1="${LINKS}" x2="${B}" y1="${y(c)}" y2="${y(c)}" class="grafiek-raster"/><text x="${LINKS - 8}" y="${y(c)}" class="grafiek-as" text-anchor="end" dominant-baseline="middle">${kort(c)}</text>`)
			.join("");
		const maanden = j.maanden
			.map((m, i) => {
				const x = LINKS + i * band + (band - (staaf * 2 + 2)) / 2;
				const naam = MAANDEN[i].slice(0, 3);
				return `<g class="grafiek-maand" data-maand="${i}"${m.voorbij ? "" : ' data-later'}>
					<rect class="grafiek-raak" x="${LINKS + i * band}" y="${BOVEN}" width="${band}" height="${H - BOVEN}"/>
					<path d="${pad(x, staaf, m.omzet)}" class="grafiek-omzet"/>
					<path d="${pad(x + staaf + 2, staaf, m.kosten)}" class="grafiek-kosten"/>
					<text x="${LINKS + i * band + band / 2}" y="${H - 8}" class="grafiek-as" text-anchor="middle">${naam}</text>
				</g>`;
			})
			.join("");
		const doos = $("[data-grafiek]");
		doos.innerHTML = `<svg viewBox="0 0 ${B} ${H}" role="img" aria-label="Omzet en vaste kosten per maand in ${j.jaar}; de tabel hieronder heeft de bedragen">
			${lijnen}<line x1="${LINKS}" x2="${B}" y1="${basis}" y2="${basis}" class="grafiek-basis"/>${maanden}</svg>
			<div class="grafiek-tip" role="status" hidden></div>`;

		const tip = doos.querySelector(".grafiek-tip");
		const toon = (groep) => {
			const m = j.maanden[groep.dataset.maand];
			for (const g of doos.querySelectorAll(".grafiek-maand")) g.toggleAttribute("data-actief", g === groep);
			tip.innerHTML = `<strong>${maandNaam(m.maand)}</strong>
				<span><i class="stip stip-omzet"></i>Omzet ${geld(m.omzet)}</span>
				<span><i class="stip stip-kosten"></i>Vaste kosten ${geld(m.kosten)}</span>
				<span>Over ${geld(m.winst)}</span>`;
			tip.hidden = false;
			const vak = groep.querySelector(".grafiek-raak").getBoundingClientRect();
			const buiten = doos.getBoundingClientRect();
			const links = vak.left - buiten.left + vak.width / 2;
			tip.style.left = `${Math.min(Math.max(links, 90), buiten.width - 90)}px`;
		};
		const verberg = () => {
			tip.hidden = true;
			for (const g of doos.querySelectorAll(".grafiek-maand")) g.removeAttribute("data-actief");
		};
		doos.onpointerover = (e) => {
			const groep = e.target.closest(".grafiek-maand");
			if (groep) toon(groep);
		};
		doos.onpointerleave = verberg;
	}

	function tekenBtw() {
		const doos = $("[data-btw]");
		if (!gegevens.btw.length) {
			doos.innerHTML = `<p class="leeg">Nog geen verstuurde facturen.</p>`;
		} else {
			doos.innerHTML = `<div class="tabel-schuif"><table class="tabel">
				<thead><tr><th scope="col">Kwartaal</th><th scope="col">Rubriek</th><th scope="col" class="getal">Omzet excl. btw</th><th scope="col" class="getal">Btw</th><th scope="col">Aangifte vóór</th></tr></thead>
				${gegevens.btw
					.map((k) => {
						const tarieven = Object.entries(k.tarieven).sort((a, b) => b[0] - a[0]);
						const voorbij = k.deadline < gegevens.vandaag;
						return `<tbody class="kwartaal">${tarieven
							.map(
								([tarief, t], i) => `<tr>
									${i === 0 ? `<th scope="rowgroup" rowspan="${tarieven.length + (tarieven.length > 1 ? 1 : 0)}">Q${k.kwartaal} ${k.jaar}<span class="tabel-sub">${k.aantal} ${k.aantal === 1 ? "factuur" : "facturen"}</span></th>` : ""}
									<td>${RUBRIEK[tarief] ?? `${tarief}%`}</td>
									<td class="getal">${geld(t.omzet)}</td>
									<td class="getal">${geld(t.btw)}</td>
									${i === 0 ? `<td rowspan="${tarieven.length + (tarieven.length > 1 ? 1 : 0)}">${datumMetJaar(k.deadline)}${voorbij ? ' <span class="label-stil">voorbij</span>' : ""}</td>` : ""}
								</tr>`,
							)
							.join("")}${
							tarieven.length > 1
								? `<tr class="tabel-som"><td>Totaal</td><td class="getal">${geld(k.omzet)}</td><td class="getal">${geld(k.btw)}</td></tr>`
								: ""
						}</tbody>`;
					})
					.join("")}
				</table></div>`;
		}

		// jaren met facturen, het nieuwste eerst
		const keuze = $("[data-export]").jaar;
		const jaren = [...new Set(gegevens.facturen.map((f) => f.datum.slice(0, 4)))].sort().reverse();
		const was = keuze.value;
		keuze.innerHTML = jaren.map((j) => `<option>${j}</option>`).join("");
		if (jaren.includes(was)) keuze.value = was;
		$("[data-export] button").disabled = !jaren.length;
	}

	// ---- crediteren: een creditfactuur maken en mailen ----
	$("[data-facturen]").addEventListener("click", async (e) => {
		const knop = e.target.closest("[data-crediteer]");
		if (!knop) return;
		const f = gegevens.facturen.find((f) => f.nummer === knop.dataset.crediteer);
		const klant = gegevens.klanten.find((k) => k.id === f.klant_id);
		const vraag = [
			`Factuur ${f.nummer} van ${f.klant_naam} (${geld(f.totaal)}) crediteren?`,
			`Er gaat meteen een creditfactuur van ${geld(-f.totaal)} naar ${klant?.email ?? f.klant_naam}, met een eigen nummer. Factuur ${f.nummer} hoeft dan niet meer betaald te worden.`,
			f.betaald_op ? "Deze factuur is al betaald: het bedrag moet je zelf terugboeken naar de klant." : "",
			"Daarna maak je zelf de goede factuur via Losse factuur maken.",
		]
			.filter(Boolean)
			.join("\n\n");
		if (!confirm(vraag)) return;
		knop.disabled = true;
		knop.setAttribute("aria-busy", "true");
		try {
			const { nummer }= await api("/admin/factuur/crediteer", { nummer: f.nummer });
			await laad();
			gelukt.textContent = `Creditfactuur ${nummer} voor ${f.nummer} is verstuurd naar ${klant?.email ?? f.klant_naam}.`;
			gelukt.hidden = false;
			fout.hidden = true;
		} catch (err) {
			knop.disabled = false;
			knop.removeAttribute("aria-busy");
			fout.textContent = err.message;
			fout.hidden = false;
		}
	});

	// ---- PDF downloaden en opnieuw mailen ----
	$("[data-facturen]").addEventListener("click", async (e) => {
		const pdf = e.target.closest("[data-pdf]");
		const opnieuw = e.target.closest("[data-opnieuw]");
		const knop = pdf ?? opnieuw;
		if (!knop) return;
		const f = gegevens.facturen.find((f) => f.nummer === (pdf ? pdf.dataset.pdf : opnieuw.dataset.opnieuw));
		const klant = gegevens.klanten.find((k) => k.id === f.klant_id);
		if (opnieuw && !confirm(`Factuur ${f.nummer} (${geld(f.totaal)}) nog een keer mailen naar ${klant?.email ?? f.klant_naam}? Je krijgt zelf een kopie.`)) return;
		knop.disabled = true;
		knop.setAttribute("aria-busy", "true");
		try {
			if (pdf) {
				await api.download(`/admin/factuur/pdf?nummer=${encodeURIComponent(f.nummer)}`, `Factuur ${f.nummer}.pdf`);
			} else {
				await api("/admin/factuur/opnieuw", { nummer: f.nummer });
				gelukt.textContent = `Factuur ${f.nummer} is opnieuw gemaild naar ${klant?.email ?? f.klant_naam}.`;
				gelukt.hidden = false;
			}
			fout.hidden = true;
		} catch (err) {
			fout.textContent = err.message;
			fout.hidden = false;
		} finally {
			knop.disabled = false;
			knop.removeAttribute("aria-busy");
		}
	});

	// ---- export voor de boekhouder ----
	$("[data-export]").addEventListener("submit", async (e) => {
		e.preventDefault();
		const knop = e.target.querySelector("button");
		const jaar = e.target.jaar.value;
		knop.disabled = true;
		knop.setAttribute("aria-busy", "true");
		knop.textContent = "Bezig met inpakken";
		try {
			await api.download(`/admin/export?jaar=${jaar}`, `Facturen ${jaar}.zip`);
			fout.hidden = true;
		} catch (err) {
			fout.textContent = err.message;
			fout.hidden = false;
		} finally {
			knop.disabled = false;
			knop.removeAttribute("aria-busy");
			knop.textContent = "Zip downloaden";
		}
	});

	// ---- betaald afvinken ----
	$("[data-facturen]").addEventListener("change", async (e) => {
		const vak = e.target.closest("[data-betaald]");
		if (!vak) return;
		vak.disabled = true;
		try {
			await api("/admin/factuur/betaald", { nummer: vak.dataset.betaald, betaald: vak.checked });
			await laad();
		} catch (err) {
			vak.checked = !vak.checked;
			vak.disabled = false;
			fout.textContent = err.message;
			fout.hidden = false;
		}
	});

	// ---- factuur verwijderen, vanuit Facturen of de agenda ----
	async function verwijderFactuur(knop) {
		const f = gegevens.facturen.find((f) => f.nummer === knop.dataset.verwijderFactuur);
		const [jaar] = f.nummer.split("-");
		const laatste = !gegevens.facturen.some((g) => g.nummer.startsWith(`${jaar}-`) && g.nummer > f.nummer);
		const dezeMaand = f.maand === gegevens.vandaag.slice(0, 7);
		const vraag = [
			`Factuur ${f.nummer} van ${f.klant_naam} (${geld(f.totaal)}) verwijderen? Dit kan niet ongedaan worden.`,
			"De klant heeft de mail al ontvangen; bij een fout is crediteren netter (de knop naast de prullenbak), dan blijft de nummering kloppen.",
			laatste
				? "Het nummer komt vrij voor de volgende factuur."
				: "Er valt dan een gat in de nummering, omdat er al latere facturen zijn.",
			dezeMaand ? "Let op: bij de volgende run krijgt deze klant deze maand opnieuw een factuur, tenzij je hem op pauze zet." : "",
		]
			.filter(Boolean)
			.join("\n\n");
		if (!confirm(vraag)) return;
		knop.disabled = true;
		knop.setAttribute("aria-busy", "true");
		try {
			await api("/admin/factuur/verwijder", { nummer: f.nummer });
			await laad();
			gelukt.textContent = `Factuur ${f.nummer} is verwijderd.`;
			gelukt.hidden = false;
		} catch (err) {
			knop.disabled = false;
			knop.removeAttribute("aria-busy");
			fout.textContent = err.message;
			fout.hidden = false;
		}
	}
	for (const doos of [$("[data-facturen]"), $("[data-agenda]")])
		doos.addEventListener("click", (e) => {
			const knop = e.target.closest("[data-verwijder-factuur]");
			if (knop) verwijderFactuur(knop);
		});

	// ---- een geplande maandfactuur overslaan, vanuit de agenda ----
	$("[data-agenda]").addEventListener("click", async (e) => {
		const knop = e.target.closest("[data-overslaan]");
		if (!knop) return;
		const k = gegevens.klanten.find((k) => k.id === knop.dataset.overslaan);
		const maand = maandNaam(knop.dataset.maand);
		if (!confirm(`De factuur van ${maand} voor ${k.naam} (${geld(k.totaal)}) overslaan? Die gaat dan niet automatisch de deur uit. De maanden daarna gaan gewoon door.`)) return;
		knop.disabled = true;
		knop.setAttribute("aria-busy", "true");
		try {
			await api("/admin/factuur/overslaan", { klant_id: k.id, maand: knop.dataset.maand });
			await laad();
			gelukt.textContent = `De factuur van ${maand} voor ${k.naam} wordt overgeslagen.`;
			gelukt.hidden = false;
		} catch (err) {
			knop.disabled = false;
			knop.removeAttribute("aria-busy");
			fout.textContent = err.message;
			fout.hidden = false;
		}
	});

	// ---- vensters met formulieren ----
	function venster(id, pad, verwijderPad, naarInvoer) {
		const dialoog = document.getElementById(id);
		const form = dialoog.querySelector("form");
		const melding = form.querySelector("output");
		const opslaan = form.querySelector('[type="submit"]');
		const verwijder = form.querySelector("[data-verwijder]");

		function open(vul) {
			form.reset();
			melding.textContent = "";
			for (const veld of form.elements) veld.removeAttribute?.("aria-invalid");
			vul?.(form);
			verwijder.hidden = !form.sleutel.value;
			dialoog.showModal();
			form.querySelector("input:not([type=hidden]), select").focus();
		}

		async function bezig(knop, actie) {
			melding.textContent = "";
			for (const b of form.querySelectorAll("button")) b.disabled = true;
			knop.setAttribute("aria-busy", "true");
			try {
				await actie();
				dialoog.close();
				await laad();
			} catch (e) {
				melding.textContent = e.message;
			} finally {
				for (const b of form.querySelectorAll("button")) b.disabled = false;
				knop.removeAttribute("aria-busy");
			}
		}

		form.addEventListener("submit", (e) => {
			e.preventDefault();
			let invoer;
			try {
				invoer = naarInvoer(form);
			} catch (fout) {
				melding.textContent = fout.message;
				return;
			}
			bezig(opslaan, () => (typeof pad === "function" ? pad(invoer) : api(pad, invoer)));
		});
		verwijder.addEventListener("click", () => {
			if (!confirm("Weet je het zeker? Dit kan niet ongedaan worden.")) return;
			bezig(verwijder, () => api(verwijderPad, { id: form.sleutel.value }));
		});
		form.querySelector("[data-sluit]").addEventListener("click", () => dialoog.close());
		open.bezig = bezig;
		return open;
	}

	// factuurregels: per regel een vak voor de omschrijving en een voor het bedrag
	const regelLijst = document.querySelector("[data-regels]");
	function nummerRegels() {
		const regels = [...regelLijst.children];
		regels.forEach((li, i) => {
			li.querySelector(".regel-omschrijving").setAttribute("aria-label", `Omschrijving regel ${i + 1}`);
			li.querySelector(".regel-bedrag").setAttribute("aria-label", `Bedrag regel ${i + 1}, zonder btw`);
			li.querySelector("[data-regel-weg]").hidden = regels.length === 1;
		});
	}
	function regelErbij(omschrijving = "", bedrag = "") {
		const li = document.createElement("li");
		li.className = "regel";
		li.innerHTML = `<input class="regel-omschrijving" autocomplete="off" placeholder="Hosting en onderhoud" />
			<span class="regel-euro"><span aria-hidden="true">€</span><input class="regel-bedrag" inputmode="decimal" autocomplete="off" placeholder="49,95" /></span>
			<button type="button" class="knop-tekst" data-regel-weg>Weg</button>`;
		li.querySelector(".regel-omschrijving").value = omschrijving;
		li.querySelector(".regel-bedrag").value = bedrag;
		regelLijst.append(li);
		nummerRegels();
		return li;
	}
	document.querySelector("[data-regel-erbij]").addEventListener("click", () => regelErbij().querySelector("input").focus());
	regelLijst.addEventListener("click", (e) => {
		if (!e.target.closest("[data-regel-weg]")) return;
		const li = e.target.closest("li");
		(li.previousElementSibling ?? li.nextElementSibling)?.querySelector("input").focus();
		li.remove();
		nummerRegels();
	});

	function leesRegels() {
		const regels = [];
		for (const li of regelLijst.children) {
			const omschrijving = li.querySelector(".regel-omschrijving");
			const bedrag = li.querySelector(".regel-bedrag");
			if (!omschrijving.value.trim() && !bedrag.value.trim()) continue;
			const leeg = !omschrijving.value.trim() ? omschrijving : !bedrag.value.trim() ? bedrag : null;
			if (leeg) {
				leeg.setAttribute("aria-invalid", "true");
				leeg.focus();
				throw new Error("Vul bij elke regel een omschrijving en een bedrag in");
			}
			regels.push({ omschrijving: omschrijving.value, bedrag: bedrag.value });
		}
		if (!regels.length) {
			regelLijst.querySelector("input").focus();
			throw new Error("Geef minstens één factuurregel");
		}
		return regels;
	}

	const openKlant = venster("klant-venster", "/admin/klant", "/admin/klant/verwijder", (form) => {
		for (const veld of form.querySelectorAll("[aria-invalid]")) veld.removeAttribute("aria-invalid");
		if (!form.vanaf.value) {
			form.vanaf.setAttribute("aria-invalid", "true");
			form.vanaf.focus();
			throw new Error("Kies de datum van de eerste factuur");
		}
		return {
			id: form.sleutel.value,
			naam: form.naam.value,
			contactpersoon: form.contactpersoon.value,
			email: form.email.value,
			straat: form.straat.value,
			postcode: form.postcode.value,
			plaats: form.plaats.value,
			vanaf: form.vanaf.value,
			btw: Number(form.btw.value),
			actief: form.actief.checked,
			regels: leesRegels(),
		};
	});

	// de factuur van deze maand meteen versturen, met de opgeslagen gegevens van de klant
	const nuKnop = document.querySelector("#klant-venster [data-nu]");
	const gelukt = $("[data-ok]");
	nuKnop.addEventListener("click", () => {
		const k = gegevens.klanten.find((k) => k.id === nuKnop.form.sleutel.value);
		const maand = new Intl.DateTimeFormat("nl-NL", { month: "long", timeZone: "UTC" }).format(alsDatum(gegevens.vandaag));
		const vraag = `De factuur van ${maand} (${geld(k.totaal)}) nu naar ${k.email} versturen? Niet-opgeslagen wijzigingen gaan niet mee.`;
		if (!confirm(vraag)) return;
		openKlant.bezig(nuKnop, async () => {
			const { nummer } = await api("/admin/factuur/nu", { id: k.id });
			gelukt.textContent = `Factuur ${nummer} is verstuurd naar ${k.email}.`;
			gelukt.hidden = false;
		});
	});

	// ---- losse factuur, bijvoorbeeld de oplevering van een website ----
	const losForm = document.querySelector('[data-formulier="los"]');
	const losLijst = losForm.querySelector("[data-los-regels]");
	const getal = (waarde) => Number(String(waarde).trim().replace(",", "."));
	const leegOfGetal = (waarde, standaard) => (String(waarde).trim() === "" ? standaard : getal(waarde));

	function nummerLosRegels() {
		const regels = [...losLijst.children];
		regels.forEach((li, i) => {
			for (const [klasse, naam] of [["omschrijving", "Omschrijving"], ["toelichting", "Toelichting"], ["aantal", "Aantal"], ["eenheid", "Eenheid"], ["bedrag", "Tarief zonder btw"]])
				li.querySelector(`.regel-${klasse}`).setAttribute("aria-label", `${naam} regel ${i + 1}`);
			li.querySelector("[data-regel-weg]").hidden = regels.length === 1;
		});
	}
	function losRegelErbij() {
		const li = document.createElement("li");
		li.className = "regel regel-los";
		li.innerHTML = `<input class="regel-omschrijving" autocomplete="off" placeholder="Nieuwe website" />
			<input class="regel-aantal" inputmode="decimal" autocomplete="off" value="1" />
			<input class="regel-eenheid" autocomplete="off" placeholder="uur" />
			<span class="regel-euro"><span aria-hidden="true">€</span><input class="regel-bedrag" inputmode="decimal" autocomplete="off" placeholder="48,00" /></span>
			<button type="button" class="knop-tekst" data-regel-weg>Weg</button>
			<input class="regel-toelichting" autocomplete="off" placeholder="Toelichting, niet verplicht" />`;
		losLijst.append(li);
		nummerLosRegels();
		return li;
	}
	losForm.querySelector("[data-los-regel-erbij]").addEventListener("click", () => losRegelErbij().querySelector("input").focus());
	losLijst.addEventListener("click", (e) => {
		if (!e.target.closest("[data-regel-weg]")) return;
		const li = e.target.closest("li");
		(li.previousElementSibling ?? li.nextElementSibling)?.querySelector("input").focus();
		li.remove();
		nummerLosRegels();
		toonLosTotaal();
	});

	// leest de regels; streng bij versturen, soepel voor het lopende totaal
	function leesLosRegels(streng) {
		const regels = [];
		for (const li of losLijst.children) {
			const [omschrijving, toelichting, aantal, eenheid, tarief] = ["omschrijving", "toelichting", "aantal", "eenheid", "bedrag"].map((k) => li.querySelector(`.regel-${k}`));
			if (!omschrijving.value.trim() && !tarief.value.trim()) continue;
			const regel = { omschrijving: omschrijving.value.trim(), toelichting: toelichting.value.trim(), aantal: leegOfGetal(aantal.value, 1), eenheid: eenheid.value.trim(), tarief: getal(tarief.value) };
			if (streng) {
				const fout = !regel.omschrijving ? [omschrijving, "Vul bij elke regel een omschrijving in"]
					: !(regel.aantal > 0) ? [aantal, "Vul een geldig aantal in"]
					: !tarief.value.trim() || !(regel.tarief >= 0) ? [tarief, "Vul bij elke regel een tarief in"]
					: null;
				if (fout) {
					fout[0].setAttribute("aria-invalid", "true");
					fout[0].focus();
					throw new Error(fout[1]);
				}
			}
			regels.push(regel);
		}
		if (streng && !regels.length) {
			losLijst.querySelector("input").focus();
			throw new Error("Geef minstens één regel");
		}
		return regels;
	}

	function berekenLos() {
		const brutto = leesLosRegels(false).reduce((som, r) => som + (Number.isFinite(r.aantal * r.tarief) ? Math.round(r.aantal * r.tarief * 100) : 0), 0);
		const korting = Math.min(Math.max(leegOfGetal(losForm.korting.value, 0) || 0, 0), 100);
		const kortingCenten = Math.round((brutto * korting) / 100);
		const subtotaal = brutto - kortingCenten;
		const btwBedrag = Math.round((subtotaal * Number(losForm.btw.value)) / 100);
		return { kortingCenten, korting, subtotaal, btwBedrag, totaal: subtotaal + btwBedrag };
	}
	function toonLosTotaal() {
		const t = berekenLos();
		losForm.querySelector("[data-los-totaal]").innerHTML = [
			t.kortingCenten ? [`Korting ${t.korting}%`, `− ${geld(t.kortingCenten)}`] : null,
			["Subtotaal zonder btw", geld(t.subtotaal)],
			[`Btw ${losForm.btw.value}%`, geld(t.btwBedrag)],
			["Totaal", geld(t.totaal)],
		]
			.filter(Boolean)
			.map(([l, w]) => `<dt>${l}</dt><dd>${w}</dd>`)
			.join("");
	}
	losForm.addEventListener("input", toonLosTotaal);
	losForm.klant.addEventListener("change", () => {
		const k = gegevens.klanten.find((k) => k.id === losForm.klant.value);
		if (k) losForm.btw.value = String(k.btw);
		toonLosTotaal();
	});

	const openLos = venster(
		"los-venster",
		async (invoer) => {
			const { nummer } = await api("/admin/factuur/los", invoer);
			gelukt.textContent = `Factuur ${nummer} is verstuurd naar ${gegevens.klanten.find((k) => k.id === invoer.klant_id).email}.`;
			gelukt.hidden = false;
		},
		null,
		(form) => {
			for (const veld of form.querySelectorAll("[aria-invalid]")) veld.removeAttribute("aria-invalid");
			const regels = leesLosRegels(true);
			const korting = leegOfGetal(form.korting.value, 0);
			if (!(korting >= 0 && korting <= 100)) {
				form.korting.setAttribute("aria-invalid", "true");
				form.korting.focus();
				throw new Error("Kies een korting van 0 tot en met 100 procent");
			}
			const k = gegevens.klanten.find((k) => k.id === form.klant.value);
			if (!confirm(`Factuur van ${geld(berekenLos().totaal)} nu naar ${k.email} versturen?`)) throw new Error("");
			return {
				klant_id: k.id,
				regels,
				korting,
				kortingTekst: form.kortingTekst.value,
				btw: Number(form.btw.value),
				offerte: form.offerte.value,
				opmerking: form.opmerking.value,
			};
		},
	);

	// standaard de 1e van volgende maand
	const eersteVanVolgendeMaand = () => {
		const [j, m] = gegevens.vandaag.split("-").map(Number);
		return m === 12 ? `${j + 1}-01-01` : `${j}-${String(m + 1).padStart(2, "0")}-01`;
	};

	const kostenForm = document.querySelector('[data-formulier="kosten"]');
	kostenForm.maand.innerHTML = MAANDEN.map((m, i) => `<option value="${i + 1}">${m}</option>`).join("");
	const toonJaar = () => (kostenForm.querySelector("[data-alleen-jaar]").hidden = kostenForm.periode.value !== "jaar");
	kostenForm.periode.addEventListener("change", toonJaar);

	const openKosten = venster("kosten-venster", "/admin/kosten", "/admin/kosten/verwijder", (form) => ({
		id: form.sleutel.value,
		naam: form.naam.value,
		bedrag: form.bedrag.value,
		valuta: form.valuta.value,
		periode: form.periode.value,
		dag: Number(form.dag.value),
		maand: Number(form.maand.value),
		vanaf: form.vanaf.value,
		actief: form.actief.checked,
	}));

	pagina.addEventListener("click", (e) => {
		const knop = e.target.closest("button");
		if (!knop) return;
		if (knop.dataset.nieuw === "klant")
			openKlant((form) => {
				nuKnop.hidden = true;
				form.vanaf.value = eersteVanVolgendeMaand();
				regelLijst.replaceChildren();
				regelErbij();
			});
		if (knop.dataset.nieuw === "los") {
			if (!gegevens.klanten.length) {
				fout.textContent = "Voeg eerst een klant toe onder Klanten.";
				fout.hidden = false;
				return;
			}
			openLos((form) => {
				form.klant.innerHTML = gegevens.klanten.map((k) => `<option value="${ontsnap(k.id)}">${ontsnap(k.naam)}</option>`).join("");
				form.btw.value = String(gegevens.klanten[0].btw);
				losLijst.replaceChildren();
				losRegelErbij();
				toonLosTotaal();
			});
		}
		if (knop.dataset.nieuw === "kosten")
			openKosten((form) => {
				form.dag.value = new Date().getDate();
				toonJaar();
			});
		if (knop.dataset.wijzigKlant) {
			const k = gegevens.klanten.find((k) => k.id === knop.dataset.wijzigKlant);
			openKlant((form) => {
				form.sleutel.value = k.id;
				form.naam.value = k.naam;
				form.contactpersoon.value = k.contactpersoon;
				form.email.value = k.email;
				form.straat.value = k.straat;
				form.postcode.value = k.postcode;
				form.plaats.value = k.plaats;
				form.vanaf.value = k.vanaf;
				form.btw.value = String(k.btw);
				regelLijst.replaceChildren();
				for (const r of k.regels) regelErbij(r.omschrijving, bedragTekst(r.bedrag));
				form.actief.checked = k.actief;
				// alleen zolang de factuur van deze maand nog niet de deur uit is
				const maand = gegevens.vandaag.slice(0, 7);
				nuKnop.hidden = gegevens.facturen.some((f) => f.klant_id === k.id && f.maand === maand);
			});
		}
		if (knop.dataset.wijzigKosten) {
			const k = gegevens.kosten.find((k) => String(k.id) === knop.dataset.wijzigKosten);
			openKosten((form) => {
				form.sleutel.value = k.id;
				form.naam.value = k.naam;
				form.bedrag.value = bedragTekst(k.bedrag / 100);
				form.valuta.value = k.valuta;
				form.periode.value = k.periode;
				form.dag.value = k.dag;
				form.maand.value = k.maand ?? 1;
				form.vanaf.value = k.vanaf ?? "";
				form.actief.checked = k.actief;
				toonJaar();
			});
		}
	});

	toonTab();
	pagina.hidden = false;
	await laad();
}
