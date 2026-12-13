import { describe, expect, it } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderApp } from './render-app'
import { fakeApi, fixtures, meta, type Role } from './fake-api'

const settle = (ms = 400) => act(() => new Promise<void>((r) => setTimeout(r, ms)))
const byText = (re: RegExp) => screen.getAllByRole('button').find((b) => re.test(b.textContent ?? ''))!

async function openPlayed(role: Role = 'coach', index = 0) {
  const user = userEvent.setup()
  renderApp(`/matches/${meta.matchIds[index]}`, role)
  await settle()
  return user
}

async function openWizard() {
  const user = await openPlayed()
  await user.click(screen.getByRole('button', { name: 'Configurer le match' }))
  await settle()
  return user
}

// The score is full (5 goals for 5): one more goal to enter means raising the score first.
async function addGoalSlot(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('tab', { name: /^1\. Score/ }))
  await user.click(screen.getByRole('button', { name: 'Ajouter un but à US Ronchin' }))
  await user.click(screen.getByRole('tab', { name: /^3\. Événements/ }))
  await user.click(screen.getByRole('button', { name: /But 6 à saisir/ }))
}

const posted = () => fakeApi.called('POST', /\/matches\/.+\/events$/)
const savedEntries = () =>
  (fakeApi.called('POST', /composition$/)[0].data as {
    entries: { userId?: string; guestFirstName?: string; isStarter: boolean; slotCode?: string }[]
  }).entries

describe('match wizard (coach, composition already saved → events step)', () => {
  it('opens on the events step and checks the goals against the score', async () => {
    await openWizard()
    expect(screen.getByText('Buts saisis pour US Ronchin')).toBeInTheDocument()
    expect(document.body.textContent).toContain('5 / 5')
    expect(document.body.textContent).not.toContain('Il manque')
    expect(document.body.textContent).toContain('⚽ First11 Last11')
    expect(document.body.textContent).toContain('🎯 Passe : First10 Last10')
    expect(document.body.textContent).toContain('⚽ First14 Last14 (penalty)')
    expect(document.body.textContent).toContain('First6 Last6')
  })

  it('records a goal in two announced steps: scorer, then the assist', async () => {
    const user = await openWizard()
    await addGoalSlot(user)
    expect(document.body.textContent).toContain('⚽ But 6 — étape 1/2 : qui a marqué ?')
    await user.click(byText(/First3 Last3/))
    expect(document.body.textContent).toContain('🎯 Étape 2/2 : qui a fait la passe à First3 Last3 ?')
    await user.click(byText(/First4 Last4/))
    await waitFor(() => expect(posted()).toHaveLength(1))
    expect(posted()[0].data).toMatchObject({ type: 'GOAL' })
    expect(posted()[0].data).not.toHaveProperty('goalType')
  })

  it('a penalty is picked in place of the assist, never with one', async () => {
    const user = await openWizard()
    await addGoalSlot(user)
    await user.click(byText(/First3 Last3/))
    await user.click(byText(/Penalty/))
    await waitFor(() => expect(posted()).toHaveLength(1))
    expect(posted()[0].data).toMatchObject({ type: 'GOAL', goalType: 'PENALTY' })
    expect(posted()[0].data).not.toHaveProperty('assistUserId')
  })

  it('lets the coach credit the assist to someone without an account', async () => {
    const user = await openWizard()
    await addGoalSlot(user)
    await user.click(byText(/First3 Last3/))
    await user.click(byText(/Guest.*non inscrit/))
    await waitFor(() => expect(posted()).toHaveLength(1))
    expect(posted()[0].data).toMatchObject({ type: 'GOAL', assistName: expect.stringContaining('Guest') })
    expect(posted()[0].data).not.toHaveProperty('assistUserId')
  })

  it('records a goal without an assist', async () => {
    const user = await openWizard()
    await addGoalSlot(user)
    await user.click(byText(/First3 Last3/))
    await user.click(byText(/Sans passe/))
    await waitFor(() => expect(posted()).toHaveLength(1))
    expect(posted()[0].data).not.toHaveProperty('goalType')
  })

  it('a double tap saves the goal once, even on a slow network', async () => {
    const user = await openWizard()
    await addGoalSlot(user)
    await user.click(byText(/First3 Last3/))
    fakeApi.on('POST', /\/events$/, () => new Promise(() => {}))
    const noAssist = byText(/Sans passe/)
    fireEvent.click(noAssist)
    fireEvent.click(noAssist)
    await settle()
    expect(posted()).toHaveLength(1)
    expect(byText(/Sans passe/)).toBeDisabled()
  })

  it('once the last goal is in, the goal panel closes instead of asking for one more', async () => {
    const user = await openWizard()
    await addGoalSlot(user)
    await user.click(byText(/First3 Last3/))
    // The refreshed list now holds the sixth goal, as the real API would return it.
    const eventsUrl = `/matches/${meta.matchIds[0]}/events`
    const events = fixtures.roles.coach[eventsUrl] as { type: string; goalType: string | null }[]
    const goal = events.find((e) => e.type === 'GOAL' && !e.goalType)!
    fakeApi.on('GET', new RegExp(`${eventsUrl}$`), [...events, { ...goal, id: 'sixth-goal' }])
    await user.click(byText(/Sans passe/))
    await waitFor(() => expect(posted()).toHaveLength(1))
    await settle()
    expect(document.body.textContent).toContain('6 / 6')
    expect(document.body.textContent).not.toContain('qui a marqué ?')
  })

  it('no goal can be added once the score is reached', async () => {
    await openWizard()
    expect(document.body.textContent).toContain('5 / 5')
    expect(screen.queryByRole('button', { name: /Ajouter un but$/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /à saisir/ })).toBeNull()
  })

  it('shows the goals still to enter when the score is higher than what was entered', async () => {
    const user = await openWizard()
    await user.click(screen.getByRole('tab', { name: /^1\. Score/ }))
    await user.click(screen.getByRole('button', { name: 'Ajouter un but à US Ronchin' }))
    await user.click(screen.getByRole('tab', { name: /^3\. Événements/ }))
    expect(document.body.textContent).toContain('5 / 6')
    expect(document.body.textContent).toContain('Il manque 1 but')
    await user.click(screen.getByRole('button', { name: /But 6 à saisir/ }))
    expect(document.body.textContent).toContain('étape 1/2 : qui a marqué ?')
  })

  it('records a yellow card and a red card', async () => {
    const user = await openWizard()
    await user.click(byText(/Carton jaune$/))
    await user.click(byText(/First5 Last5/))
    await settle()
    expect(posted()).toHaveLength(1)
    expect(posted()[0].data).toMatchObject({ type: 'YELLOW_CARD' })
    await user.click(byText(/Carton rouge$/))
    await user.click(byText(/First6 Last6/))
    await settle()
    expect(posted()).toHaveLength(2)
  })

  it('records an own goal', async () => {
    const user = await openWizard()
    await user.click(byText(/\+\s+Contre son camp$/))
    await user.click(byText(/First7 Last7/))
    await settle()
    expect(posted()).toHaveLength(1)
    expect(posted()[0].data).toMatchObject({ goalType: 'OWN_GOAL' })
  })

  it('deletes an event', async () => {
    const user = await openWizard()
    await user.click(screen.getAllByRole('button', { name: 'Supprimer' })[0])
    await waitFor(() => expect(fakeApi.called('DELETE', /\/events\/.+/).length).toBeGreaterThan(0))
  })

  it('goes back to the lineup and switches the system, everyone keeps a spot', async () => {
    const user = await openWizard()
    await user.click(screen.getByRole('button', { name: 'Précédent' }))
    await settle()
    expect(screen.getByText('Présence et composition')).toBeInTheDocument()
    expect(screen.getByLabelText('11 titulaires sur 11')).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: '4-4-2 à plat' }))
    await user.click(screen.getByRole('button', { name: 'Enregistrer et continuer' }))
    await waitFor(() => expect(fakeApi.called('POST', /composition$/)).toHaveLength(1))
    const starters = savedEntries().filter((e) => e.isStarter)
    expect(starters).toHaveLength(11)
    expect(starters.every((e) => !!e.slotCode)).toBe(true)
  })

  it('sends a starter to the bench from the picker, then puts the usual goalkeeper back', async () => {
    const user = await openWizard()
    await user.click(screen.getByRole('button', { name: 'Précédent' }))
    await settle()
    await user.click(screen.getByRole('button', { name: 'GB : First3 Last3' }))
    await user.click(within(screen.getByRole('dialog', { name: 'GB — First3 Last3' })).getByRole('button', { name: 'Sur le banc' }))
    expect(screen.getByLabelText('10 titulaires sur 11')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'GB : poste vide' }))
    const sheet = screen.getByRole('dialog', { name: /Poste GB/ })
    expect(sheet.textContent).toContain('Jouent habituellement GB')
    await user.click(within(sheet).getByRole('button', { name: /First3 Last3/ }))
    expect(screen.getByLabelText('11 titulaires sur 11')).toBeInTheDocument()
  })

  it('saves a lineup with a spot left empty and the player on the bench', async () => {
    const user = await openWizard()
    await user.click(screen.getByRole('button', { name: 'Précédent' }))
    await settle()
    await user.click(screen.getByRole('button', { name: 'GB : First3 Last3' }))
    await user.click(within(screen.getByRole('dialog', { name: 'GB — First3 Last3' })).getByRole('button', { name: 'Sur le banc' }))
    await user.click(screen.getByRole('button', { name: /Enregistrer \(10\/11 titulaires\)/ }))
    await waitFor(() => expect(fakeApi.called('POST', /composition$/)).toHaveLength(1))
    expect(savedEntries().filter((e) => e.isStarter)).toHaveLength(10)
  })

  it('adds a player who is not registered, by name, to the bench', async () => {
    const user = await openWizard()
    await user.click(screen.getByRole('button', { name: 'Précédent' }))
    await settle()
    await user.click(screen.getAllByRole('button', { name: '+ Ajouter' })[0])
    const sheet = screen.getByRole('dialog', { name: 'Ajouter un remplaçant' })
    await user.type(within(sheet).getByPlaceholderText('Prénom'), 'Nouveau')
    await user.type(within(sheet).getByPlaceholderText('Nom (optionnel)'), 'Joueur')
    await user.click(within(sheet).getByRole('button', { name: /Joueur non inscrit/ }))
    await settle()
    expect(screen.getByRole('button', { name: 'Nouveau Joueur' })).toBeInTheDocument()
  })

  it('the recap counts goals per player, and finishing sends the confirmation', async () => {
    const user = await openWizard()
    await user.click(screen.getByRole('tab', { name: /^4\. Récap/ }))
    expect(document.body.textContent).toContain('First11 Last11 x4, First14 Last14')
    expect(document.body.textContent).toContain('First10 Last10 x3')
    await user.click(screen.getByRole('button', { name: 'Terminer' }))
    await waitFor(() => expect(fakeApi.called('PATCH', /\/matches\/[^/]+$/).length).toBeGreaterThan(0))
    expect(fakeApi.called('PATCH', /\/matches\/[^/]+$/)[0].data).toMatchObject({ resultConfirmed: true })
  })

  it('the score comes first and can be adjusted and saved again', async () => {
    const user = await openWizard()
    await user.click(screen.getByRole('tab', { name: /^1\. Score/ }))
    await user.click(screen.getByRole('button', { name: 'Ajouter un but à US Ronchin' }))
    await user.click(screen.getByRole('button', { name: 'Retirer un but à Opponent 0' }).closest('div')!.querySelector('button[aria-label^="Ajouter"]')!)
    await user.click(screen.getByRole('button', { name: 'Enregistrer le score' }))
    await waitFor(() => expect(fakeApi.called('PATCH', /\/matches\/[^/]+$/).length).toBeGreaterThan(0))
    expect(fakeApi.called('PATCH', /matches/)[0].data).toMatchObject({ scoreHome: 6, scoreAway: 1, status: 'PLAYED' })
    await settle()
    expect(screen.getByText('Présence et composition')).toBeInTheDocument()
  })

  it('a score already saved moves on to the compo from its own button, and the stepper marks the done steps', async () => {
    const user = await openWizard()
    expect(screen.getByRole('tab', { name: '1. Score (fait)' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^3\. Événements/ })).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('tab', { name: /^1\. Score/ }))
    await user.click(screen.getByRole('button', { name: /Score enregistré · Continuer/ }))
    expect(screen.getByText('Présence et composition')).toBeInTheDocument()
    expect(fakeApi.called('PATCH', /\/matches\/[^/]+$/)).toHaveLength(0)
  })

  describe('« Reprendre la compo du dernier match »', () => {
    // The match being filled is Opponent 0, played 2026-09-02 at 15:00.
    const current = () => fixtures.roles.coach[`/matches/${meta.matchIds[0]}`] as Record<string, unknown>
    const template = () =>
      (fixtures.roles.coach[`/matches/${meta.matchIds[0]}/composition`] as { userId: string | null; isStarter: boolean }[]).filter((e) => e.userId)
    const other = (id: string, opponent: string, date: string, kickOffTime: string | null, status = 'PLAYED') => ({
      ...current(),
      id,
      opponent,
      date,
      kickOffTime,
      status,
    })
    async function copyFrom(matches: Record<string, unknown>[], compositions: Record<string, unknown[]>) {
      const user = await openWizard()
      await user.click(screen.getByRole('tab', { name: /^2\. Compo/ }))
      fakeApi.on('GET', /\/matches$/, [current(), ...matches])
      for (const [id, entries] of Object.entries(compositions)) {
        fakeApi.on('GET', new RegExp(`/matches/${id}/composition$`), entries)
      }
      await user.click(screen.getByRole('button', { name: 'Reprendre la compo du dernier match' }))
      await settle()
      return user
    }
    const fetchedCompositions = () =>
      fakeApi.called('GET', /\/composition$/).map((c) => c.url.split('/')[2])

    it('takes the latest match strictly before this one: same day only with an earlier kick-off', async () => {
      await copyFrom(
        [
          other('later-same-day', 'Plus Tard FC', '2026-09-02', '18:00:00'),
          other('after', 'Après FC', '2026-09-05', '15:00:00'),
          other('not-played', 'Pas Joué FC', '2026-09-01', '15:00:00', 'SCHEDULED'),
          other('earlier-same-day', 'Matin FC', '2026-09-02', '10:00:00'),
          other('no-time', 'Sans Heure FC', '2026-09-02', null),
          other('day-before', 'Veille FC', '2026-09-01', '15:00:00'),
        ],
        { 'earlier-same-day': template(), 'no-time': template(), 'day-before': template() },
      )
      expect(screen.getByText(/Compo reprise du match contre Matin FC/)).toBeInTheDocument()
      expect(fetchedCompositions()).not.toContain('later-same-day')
      expect(fetchedCompositions()).not.toContain('after')
      expect(fetchedCompositions()).not.toContain('not-played')
      // Starters back on their spots.
      const starters = template().filter((e) => e.isStarter).length
      expect(screen.getByLabelText(`${starters} titulaires sur 11`)).toBeInTheDocument()
    })

    it('a match with no kick-off time on the same day counts as earlier', async () => {
      await copyFrom([other('no-time', 'Sans Heure FC', '2026-09-02', null)], { 'no-time': template() })
      expect(screen.getByText(/Compo reprise du match contre Sans Heure FC/)).toBeInTheDocument()
    })

    it('skips a compo with nobody registered and says when nothing is found', async () => {
      const onlyGuests = [{ ...template()[0], userId: null, guestFirstName: 'Invité', guestLastName: 'Seul' }]
      await copyFrom([other('guests-only', 'Invités FC', '2026-09-01', '15:00:00')], { 'guests-only': onlyGuests })
      expect(screen.getByText('Aucune compo trouvée sur les derniers matchs.')).toBeInTheDocument()
    })

    it('keeps the players without an account already added, on the bench', async () => {
      await copyFrom([other('day-before', 'Veille FC', '2026-09-01', '15:00:00')], { 'day-before': template() })
      expect(screen.getByText(/Joueurs non inscrits gardés sur le banc/)).toBeInTheDocument()
      expect(screen.queryByText(/Présents pas encore placés/)).toBeNull()
    })

    it('says so when the last compo cannot be fetched, instead of doing nothing', async () => {
      const user = await openWizard()
      await user.click(screen.getByRole('tab', { name: /^2\. Compo/ }))
      fakeApi.on('GET', /\/matches$/, { message: 'Erreur serveur' }, 500)
      await user.click(screen.getByRole('button', { name: 'Reprendre la compo du dernier match' }))
      await settle()
      expect(screen.getByText('Impossible de récupérer la compo du dernier match. Réessaie.')).toBeInTheDocument()
    })
  })

  it('the match can be edited from any step', async () => {
    const user = await openWizard()
    await user.click(screen.getByRole('button', { name: 'Modifier le match' }))
    await settle()
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }))
    await waitFor(() => expect(fakeApi.called('PATCH', /matches\/[^/]+$/).length).toBeGreaterThan(0))
  })

  it('closing the configuration hides the wizard', async () => {
    const user = await openWizard()
    await user.click(screen.getByRole('button', { name: 'Fermer la configuration' }))
    await settle()
    expect(screen.queryByText('Buts saisis pour US Ronchin')).toBeNull()
  })
})

describe('played match — player view', () => {
  // The vote recap repeats the result in its own scoreboard: this looks at the page behind it.
  const onPage = (text: string) => screen.getAllByText(text).filter((el) => !el.closest('[role="dialog"]'))

  it('shows the final score with both team names and the result', async () => {
    await openPlayed('player', 0)
    expect(document.body.textContent).toContain('US Ronchin')
    expect(document.body.textContent).toContain('Opponent 0')
    expect(onPage('Victoire')).toHaveLength(1)
  })

  it('a defeat reads as such', async () => {
    await openPlayed('player', 3)
    expect(onPage('Défaite')).toHaveLength(1)
  })

  it('the vote opens on a summary of the match: score, scorers, cards, who played', async () => {
    const user = await openPlayed('player', 0)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Le match en bref')
    expect(within(dialog).getByRole('heading', { name: 'US Ronchin 5 – 0 Opponent 0' })).toBeInTheDocument()
    // Shown as a scoreboard: each team in its own block, the score between them.
    expect(within(dialog).getByText('US Ronchin', { selector: 'span' })).toBeInTheDocument()
    expect(within(dialog).getByText('Opponent 0', { selector: 'span' })).toBeInTheDocument()
    expect(within(dialog).getByText('Victoire')).toBeInTheDocument()
    expect(dialog.textContent).toContain('First11 Last11 x4, First14 Last14')
    expect(dialog.textContent).toContain('First6 Last6')
    expect(dialog.textContent).toContain('Qui a joué')
    await user.click(within(dialog).getByRole('button', { name: 'Commencer le vote' }))
    expect(within(dialog).getByText(/Vote obligatoire/)).toBeInTheDocument()
  })

  it('each candidate shows what he did this match under his name', async () => {
    const user = await openPlayed('player', 0)
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Commencer le vote' }))
    expect(within(dialog).getByRole('button', { name: /First6.*🟨/ })).toBeInTheDocument()
  })

  it('an own goal shows as the red ball, in the summary and under the name', async () => {
    const eventsUrl = `/matches/${meta.matchIds[0]}/events`
    const events = fixtures.roles.coach[eventsUrl] as { type: string; userId: string | null; user: unknown }[]
    const booked = events.find((e) => e.type === 'YELLOW_CARD')!
    const user = userEvent.setup()
    renderApp(`/matches/${meta.matchIds[0]}`, 'player')
    fakeApi.on('GET', new RegExp(`${eventsUrl}$`), [
      ...events,
      { ...booked, id: 'own-goal', type: 'GOAL', goalType: 'OWN_GOAL', minute: 70, assistUserId: null, assistUser: null },
    ])
    await settle()
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Contre son camp')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Commencer le vote' }))
    expect(within(dialog).getByRole('button', { name: /First6.*🟨 contre son camp/ })).toBeInTheDocument()
  })

  it('a player who has not voted yet is asked for the patron de la défense, blank allowed', async () => {
    const user = await openPlayed('player', 0)
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Commencer le vote' }))
    expect(within(dialog).getByText(/Vote obligatoire/)).toBeInTheDocument()
    const vote = within(dialog).getByRole('button', { name: 'Voter' })
    expect(vote).toBeDisabled()
    await user.click(within(dialog).getByRole('button', { name: /First3/ }))
    await user.click(vote)
    await waitFor(() => expect(fakeApi.called('PUT', /defense-boss$/)).toHaveLength(1))
    expect(fakeApi.called('PUT', /defense-boss$/)[0].data).toHaveProperty('votedForId')
  })

  it('a blank vote is sent without a target', async () => {
    const user = await openPlayed('player', 0)
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Commencer le vote' }))
    await user.click(within(dialog).getByRole('button', { name: 'Vote blanc' }))
    await waitFor(() => expect(fakeApi.called('PUT', /defense-boss$/)).toHaveLength(1))
    expect(fakeApi.called('PUT', /defense-boss$/)[0].data).not.toHaveProperty('votedForId')
  })

  it('the coach sees the summary too', async () => {
    await openPlayed('coach', 2)
    expect(document.body.textContent).toContain('Match nul')
  })
})

describe('linking a guest to an account (coach, played match)', () => {
  it('a player entered by name can be linked once he has an account', async () => {
    const user = userEvent.setup()
    const users = fixtures.roles.coach['/users'] as Record<string, unknown>[]
    const newcomer = { ...users.find((u) => u.role === 'PLAYER'), id: 'newcomer-1', firstName: 'Nouveau', lastName: 'Compte', email: 'n@x.io', role: 'PLAYER', status: 'ACTIVE' }
    renderApp(`/matches/${meta.matchIds[0]}`, 'coach')
    fakeApi.on('GET', /^\/users$/, [...users, newcomer])
    await settle(900)
    await user.click(screen.getByRole('tab', { name: 'Composition' }))
    await user.click(screen.getAllByText('Lier à un compte')[0])
    const combo = screen.getAllByRole('combobox').at(-1)!
    combo.focus()
    await user.keyboard('{Enter}{ArrowDown}{Enter}')
    await settle()
    const confirm = screen.getAllByRole('button').find((b) => (b.textContent ?? '').trim() === 'OK' && !b.hasAttribute('disabled'))
    expect(confirm).toBeDefined()
    await user.click(confirm!)
    await waitFor(() => expect(fakeApi.called('PATCH', /composition\/.+\/link$/)).toHaveLength(1))
    expect(fakeApi.called('PATCH', /link$/)[0].data).toHaveProperty('userId')
  })
})
