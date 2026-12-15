<?php
function h($value): string {
    return htmlspecialchars((string) $value, ENT_QUOTES);
}

function render_buttons(array $actions): string {
    $out = '';
    foreach ($actions as $a) {
        $out .= '<form method="post" action="' . h($a['url']) . '"><button type="submit">' . h($a['label']) . '</button></form> ';
    }
    return $out;
}

function render_field(array $f, int $formNo): string {
    $id = "f$formNo-{$f['name']}";
    $name = h($f['name']);
    if ($f['type'] === 'select') {
        $control = "<select id=\"$id\" name=\"$name\">";
        foreach ($f['options'] as [$value, $label]) {
            $control .= '<option value="' . h($value) . '">' . h($label) . '</option>';
        }
        $control .= '</select>';
    } elseif ($f['type'] === 'textarea') {
        $control = "<textarea id=\"$id\" name=\"$name\">" . h($f['value']) . '</textarea>';
    } else {
        $control = "<input id=\"$id\" type=\"{$f['type']}\" name=\"$name\" value=\"" . h($f['value']) . '">';
    }
    return "<div class=\"field\"><label for=\"$id\">" . h($f['label']) . "</label>$control</div>";
}

function render_block(array $b, int $no): string {
    switch ($b['t']) {
        case 'text':
            return '<p>' . h($b['text']) . '</p>';
        case 'stat':
            return '<p><strong>' . h($b['label']) . ': ' . h($b['value']) . '</strong></p>';
        case 'links':
            return '<p>' . implode(' ', array_map(fn($l) => '<a href="' . h($l[0]) . '">' . h($l[1]) . '</a>', $b['links'])) . '</p>';
        case 'details':
            return '<section><dl>' . implode('', array_map(fn($i) => '<dt>' . h($i[0]) . '</dt><dd>' . h($i[1]) . '</dd>', $b['items'])) . '</dl></section>';
        case 'actions':
            return '<div>' . render_buttons($b['actions']) . '</div>';
        case 'table':
            $out = '<section><table><caption><h2>' . h($b['caption']) . '</h2></caption><thead><tr>';
            foreach ($b['columns'] as $c) {
                $out .= '<th scope="col">' . h($c) . '</th>';
            }
            $out .= '</tr></thead><tbody>';
            $withActions = end($b['columns']) === 'Actions';
            foreach ($b['rows'] as $r) {
                $out .= '<tr><td>' . $r['id'] . '</td>';
                foreach ($r['cells'] as $i => $cell) {
                    $text = $i === 0 && $r['href'] ? '<a href="' . h($r['href']) . '">' . h($cell) . '</a>' : h($cell);
                    $out .= "<td>$text</td>";
                }
                $out .= ($withActions ? '<td>' . render_buttons($r['actions']) . '</td>' : '') . '</tr>';
            }
            if (!$b['rows']) {
                $out .= '<tr><td colspan="' . count($b['columns']) . '">No records.</td></tr>';
            }
            return $out . '</tbody></table></section>';
        case 'form':
            $out = '<section><h2>' . h($b['heading']) . '</h2><form method="post" action="' . h($b['url']) . '" novalidate>';
            foreach ($b['fields'] as $f) {
                $out .= render_field($f, $no);
            }
            return $out . '<button type="submit">' . h($b['submit']) . '</button></form></section>';
    }
    return '';
}

function render_page(?array $user, array $model, ?string $message = null, bool $error = false): string {
    $head = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<title>' . h($model['title']) . ' - FlowBed</title><link rel="icon" href="data:,"><style>'
        . file_get_contents(SPEC . '/style.css') . '</style></head><body><header><strong>FlowBed</strong>';
    if ($user) {
        foreach (nav($user) as [$href, $label]) {
            $head .= " <a href=\"$href\">" . h($label) . '</a>';
        }
        $head .= '<form method="post" action="/logout"><span>' . h($user['name']) . '</span><button type="submit">Log out</button></form>';
    }
    $body = '</header><main><h1>' . h($model['title']) . '</h1>';
    if ($message !== null && $message !== '') {
        $body .= '<p class="msg' . ($error ? ' error' : '') . '" role="' . ($error ? 'alert' : 'status') . '">' . h($message) . '</p>';
    }
    foreach ($model['blocks'] as $i => $block) {
        $body .= render_block($block, $i + 1);
    }
    return $head . $body . '</main></body></html>';
}
