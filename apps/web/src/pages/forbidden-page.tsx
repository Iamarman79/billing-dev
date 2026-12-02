import { Link } from 'react-router';
import { Button } from '../components/ui/button.js';
import { EmptyState } from '../components/ui/empty-state.js';
import { PageHeader } from '../components/ui/page-header.js';

/** Access denied, without revealing anything about the protected content (UX-13). */
export function ForbiddenPage() {
  return (
    <>
      <PageHeader title="Access denied" />
      <EmptyState
        title="You don’t have access to this page"
        action={
          <Button asChild variant="secondary">
            <Link to="/dashboard">Go to dashboard</Link>
          </Button>
        }
      >
        <p>Ask an administrator if you think you need access.</p>
      </EmptyState>
    </>
  );
}

export function NotFoundPage() {
  return (
    <>
      <PageHeader title="Page not found" />
      <EmptyState
        title="This page doesn’t exist or isn’t available"
        action={
          <Button asChild variant="secondary">
            <Link to="/dashboard">Go to dashboard</Link>
          </Button>
        }
      />
    </>
  );
}
