import { Link } from 'react-router';
import type { Screen } from '../app/screens.js';
import { Card } from '../components/ui/card.js';
import { InlineAlert } from '../components/ui/inline-alert.js';
import { PublicLayout } from './public-layout.js';

/** S-02 placeholders (/invite, /recover). Never reveal whether an account exists. */
export function EntryPlaceholder(props: { screen: Screen }) {
  return (
    <PublicLayout>
      <Card>
        <h1 className="text-h1 font-semibold">{props.screen.title}</h1>
        <p className="mt-1 text-muted-foreground">
          {props.screen.id} · {props.screen.summary}
        </p>
        <InlineAlert tone="info" title="Not available yet" className="mt-4">
          Delivered in {props.screen.deliveredBy}.
        </InlineAlert>
        <p className="mt-6">
          <Link className="text-primary underline underline-offset-2" to="/login">
            Back to sign in
          </Link>
        </p>
      </Card>
    </PublicLayout>
  );
}
