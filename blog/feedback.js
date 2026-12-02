// Comments + thumbs up/down for blog posts, backed by Supabase (see supabase-setup.sql).
// Usage: <div id="post-feedback" data-post="post3"></div><script src="feedback.js" defer></script>
(function () {
    const SUPABASE_URL = 'https://nzqistdhfkxvfjpkkhfl.supabase.co';
    const SUPABASE_KEY = 'sb_publishable_lJ8UY3QatGlOcsqsVnVAKQ_LPsmTbW_';
    const HEADERS = { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' };

    const root = document.getElementById('post-feedback');
    if (!root) return;
    const slug = root.dataset.post || location.pathname.split('/').pop().replace(/\.html$/, '');

    let voterId = localStorage.getItem('blogVoterId');
    if (!voterId) {
        voterId = crypto.randomUUID();
        localStorage.setItem('blogVoterId', voterId);
    }

    root.innerHTML = `
        <div class="votes">
            <button type="button" class="vote-btn" data-vote="1" aria-label="thumbs up">👍 <span class="vote-count">–</span></button>
            <button type="button" class="vote-btn" data-vote="-1" aria-label="thumbs down">👎 <span class="vote-count">–</span></button>
        </div>
        <h2>comments</h2>
        <div class="comments-list"><p class="comments-empty">loading…</p></div>
        <form class="comment-form">
            <input name="name" type="text" placeholder="name (optional)" maxlength="50">
            <textarea name="body" placeholder="leave a comment…" maxlength="2000" rows="4" required></textarea>
            <input name="website" type="text" class="hp" tabindex="-1" autocomplete="off" aria-hidden="true">
            <div class="comment-form-row">
                <button type="submit">post comment</button>
                <span class="comment-status" role="status"></span>
            </div>
        </form>`;

    const upBtn = root.querySelector('[data-vote="1"]');
    const downBtn = root.querySelector('[data-vote="-1"]');
    const list = root.querySelector('.comments-list');
    const form = root.querySelector('.comment-form');
    const status = root.querySelector('.comment-status');

    // ---------- votes ----------
    let myVote = 0;
    function renderVotes(row) {
        if (!row) return;
        myVote = row.mine || 0;
        upBtn.querySelector('.vote-count').textContent = row.up;
        downBtn.querySelector('.vote-count').textContent = row.down;
        upBtn.classList.toggle('active', myVote === 1);
        downBtn.classList.toggle('active', myVote === -1);
    }

    async function rpc(fn, args) {
        const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
            method: 'POST', headers: HEADERS, body: JSON.stringify(args),
        });
        if (!res.ok) throw new Error(await res.text());
        return (await res.json())[0];
    }

    rpc('blog_vote_counts', { p_slug: slug, p_voter: voterId }).then(renderVotes).catch(console.error);

    root.querySelector('.votes').addEventListener('click', async (e) => {
        const btn = e.target.closest('.vote-btn');
        if (!btn) return;
        const v = Number(btn.dataset.vote);
        const next = myVote === v ? 0 : v; // clicking your current vote clears it
        upBtn.disabled = downBtn.disabled = true;
        try {
            renderVotes(await rpc('blog_cast_vote', { p_slug: slug, p_voter: voterId, p_vote: next }));
        } catch (err) {
            console.error(err);
        } finally {
            upBtn.disabled = downBtn.disabled = false;
        }
    });

    // ---------- comments ----------
    function commentEl(c) {
        const el = document.createElement('div');
        el.className = 'comment';
        const meta = document.createElement('div');
        meta.className = 'comment-meta';
        const name = document.createElement('strong');
        name.textContent = c.name;
        meta.append(name, ' · ' + new Date(c.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }));
        const body = document.createElement('p');
        body.textContent = c.body;
        el.append(meta, body);
        return el;
    }

    async function loadComments() {
        try {
            const res = await fetch(
                `${SUPABASE_URL}/rest/v1/blog_comments?post_slug=eq.${encodeURIComponent(slug)}&select=name,body,created_at&order=created_at.asc`,
                { headers: HEADERS });
            if (!res.ok) throw new Error(await res.text());
            const rows = await res.json();
            list.replaceChildren(...rows.map(commentEl));
            if (!rows.length) list.innerHTML = '<p class="comments-empty">no comments yet. be the first!</p>';
        } catch (err) {
            console.error(err);
            list.innerHTML = '<p class="comments-empty">couldn\'t load comments.</p>';
        }
    }
    loadComments();

    const savedName = localStorage.getItem('blogCommentName');
    if (savedName) form.name.value = savedName;

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (form.website.value) return; // honeypot: bots fill hidden fields
        const typedName = form.name.value.trim();
        const name = typedName || 'anonymous';
        const body = form.body.value.trim();
        if (!body) return;
        const btn = form.querySelector('button');
        btn.disabled = true;
        status.textContent = 'posting…';
        try {
            const res = await fetch(`${SUPABASE_URL}/rest/v1/blog_comments`, {
                method: 'POST',
                headers: { ...HEADERS, Prefer: 'return=minimal' },
                body: JSON.stringify({ post_slug: slug, name, body }),
            });
            if (!res.ok) throw new Error(await res.text());
            if (typedName) localStorage.setItem('blogCommentName', typedName);
            form.body.value = '';
            status.textContent = 'posted!';
            await loadComments();
        } catch (err) {
            console.error(err);
            status.textContent = 'something went wrong, try again.';
        } finally {
            btn.disabled = false;
        }
    });
})();
