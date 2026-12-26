// Resolve assets from the repository root on GitHub Pages and from / locally.
if (window.location.hostname.includes('github.io')) {
    const repo = window.location.pathname.split('/')[1];
    if (repo) {
        document.write(`<base href="/${repo}/" />`);
    }
} else {
    document.write('<base href="/" />');
}
