// Dark mode (same approach as gybe-recording-helper). Load synchronously in <head> to avoid a flash.
if (localStorage.getItem('theme') === 'dark') document.documentElement.classList.add('dark');

function toggleTheme() {
	const dark = document.documentElement.classList.toggle('dark');
	localStorage.setItem('theme', dark ? 'dark' : 'light');
}
