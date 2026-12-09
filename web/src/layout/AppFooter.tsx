/** Small footer with the build's version, so users and bug reports can name it. */
export function AppFooter({ version }: { version: string }) {
  return (
    <footer className="app-footer">
      <small>
        SMS Gateway <span data-testid="app-version">{version}</span>
      </small>
    </footer>
  );
}
