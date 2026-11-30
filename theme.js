// Dark mode (same approach as gybe-recording-helper). Load synchronously in <head> to avoid a flash.
// Defaults to the OS/browser setting until the user picks a theme with the toggle.
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

function applyTheme() {
	const saved = localStorage.getItem('theme');
	const dark = saved ? saved === 'dark' : systemDark.matches;
	document.documentElement.classList.toggle('dark', dark);
}

applyTheme();
systemDark.addEventListener('change', applyTheme);

function toggleTheme() {
	const dark = document.documentElement.classList.toggle('dark');
	localStorage.setItem('theme', dark ? 'dark' : 'light');
}
